import { randomInt } from "node:crypto";
import { domainToASCII } from "node:url";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { isDisposableDomain } from "fakeout";
import { cookies } from "next/headers";
import {
  getServerSession,
  type Account,
  type DefaultSession,
  type NextAuthOptions,
} from "next-auth";
import { type Adapter, type AdapterUser } from "next-auth/adapters";
import GitHubProvider, { type GithubEmail } from "next-auth/providers/github";
import EmailProvider from "next-auth/providers/email";
import GoogleProvider from "next-auth/providers/google";
import { Provider } from "next-auth/providers/index";

import { sendSignUpEmail } from "~/server/mailer";
import { env } from "~/env";
import { SIGN_IN_CODE_LENGTH } from "~/lib/zod/signin-code-schema";
import { db } from "~/server/db";
import {
  EMAIL_SIGNIN_WINDOW_SECONDS,
  isEmailSignInRequestLimited,
  isGlobalEmailSignInLimited,
  normalizeSignInEmail,
  prepareNewEmailSignInCode,
} from "~/server/email-signin-attempts";
import { hasSignInMailRoute } from "~/server/email-signin-dns";
import { isPlatformAdmin } from "~/server/platform-admin";
import { logger } from "~/server/logger/log";

const GITHUB_OAUTH_ISSUER = "https://github.com/login/oauth";
const RESERVED_SIGN_IN_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "example",
  "test",
  "invalid",
  "localhost",
  "local",
]);

function isBlockedSignInDomain(domain: string) {
  // Check each parent at a label boundary, so subdomains match but lookalikes don't.
  while (domain.includes(".")) {
    if (RESERVED_SIGN_IN_DOMAINS.has(domain) || isDisposableDomain(domain)) {
      return true;
    }
    domain = domain.slice(domain.indexOf(".") + 1);
  }
  return RESERVED_SIGN_IN_DOMAINS.has(domain);
}

/**
 * PostgreSQL advisory-lock namespace for self-hosted user creation.
 *
 * The lock serializes only transactions that request this same key; it does not
 * lock the User table or any rows. Because pg_advisory_xact_lock is scoped to
 * the current transaction, PostgreSQL releases it automatically on commit,
 * rollback, or connection loss. A concurrent registration may wait briefly for
 * the active registration transaction to finish.
 */
const SELF_HOSTED_REGISTRATION_LOCK_ID = 1431520590;

export class SelfHostedRegistrationError extends Error {
  constructor() {
    super("A team invitation is required to create an account");
    this.name = "SelfHostedRegistrationError";
  }
}

type SignInAccount = Pick<Account, "provider" | "providerAccountId" | "type">;

function findLinkedAccount(account: SignInAccount) {
  return db.account.findUnique({
    where: {
      provider_providerAccountId: {
        provider: account.provider,
        providerAccountId: account.providerAccountId,
      },
    },
    select: { userId: true },
  });
}

export async function canRegisterSelfHostedUser(
  email?: string | null,
  account?: SignInAccount | null,
) {
  if (env.NEXT_PUBLIC_IS_CLOUD) {
    return true;
  }

  if (account?.type === "oauth" && (await findLinkedAccount(account))) {
    return true;
  }

  if (email) {
    const existingUser = await db.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existingUser) {
      return true;
    }
  }

  const registeredUser = await db.user.findFirst({
    select: { id: true },
  });

  // An empty installation always allows its bootstrap account.
  if (!registeredUser) {
    return true;
  }

  if (!email) {
    return false;
  }

  const invite = await db.teamInvite.findFirst({
    where: { email },
    select: { id: true },
  });

  return Boolean(invite);
}

async function verifiedGitHubEmail(accessToken: string) {
  try {
    const response = await fetch(
      "https://api.github.com/user/emails?per_page=100",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) return;
    const emails: GithubEmail[] = await response.json();
    const verified = emails.filter(
      (entry) => entry?.verified === true && typeof entry.email === "string",
    );
    return (verified.find((entry) => entry.primary === true) ?? verified[0])
      ?.email;
  } catch {
    // An unavailable email list must not prevent sign-in by an already linked ID.
    return undefined;
  }
}

// NextAuth v4 initializes emailVerified to null for OAuth users. Only mark
// the address proved by this provider, even for a link made while signed in.
async function recordVerifiedEmail(userId: number, email: string) {
  await db.user.updateMany({
    where: { id: userId, email: email.toLowerCase(), emailVerified: null },
    data: { emailVerified: new Date() },
  });
}

// Returning NextAuth's normal success URL stops issuance before token creation
// and preserves both redirect and json=true responses.
function emailVerificationRequestUrl() {
  const url = env.NEXTAUTH_URL;
  const base = new URL(url.startsWith("http") ? url : `https://${url}`);
  const path = base.pathname.replace(/\/$/, "") || "/api/auth";
  return `${base.origin}${path}/verify-request?provider=email&type=email`;
}

/**
 * Module augmentation for `next-auth` types. Allows us to add custom properties to the `session`
 * object and keep type safety.
 *
 * @see https://next-auth.js.org/getting-started/typescript#module-augmentation
 */
declare module "next-auth" {
  // eslint-disable-next-line no-unused-vars
  interface Session extends DefaultSession {
    user: {
      id: number;
      emailVerified?: boolean;
      isBetaUser: boolean;
      isAdmin: boolean;
      isWaitlisted: boolean;
      // ...other properties
      // role: UserRole;
    } & DefaultSession["user"];
  }

  // eslint-disable-next-line no-unused-vars
  interface User {
    id: number;
    isBetaUser: boolean;
    isAdmin: boolean;
    isWaitlisted: boolean;
  }
}

/**
 * Auth providers
 */

export function getProviders() {
  const providers: Provider[] = [];

  if (env.GITHUB_ID && env.GITHUB_SECRET) {
    providers.push(
      GitHubProvider({
        clientId: env.GITHUB_ID,
        clientSecret: env.GITHUB_SECRET,
        // GitHub now includes `iss` on OAuth callbacks, so NextAuth needs the expected issuer.
        issuer: GITHUB_OAUTH_ISSUER,
        allowDangerousEmailAccountLinking: true,
        ...(env.NEXT_PUBLIC_IS_CLOUD && {
          userinfo: {
            url: "https://api.github.com/user",
            // Override v4's profile fetch before it can pick a public or
            // primary email without checking verification. Both the provider
            // mapper and signIn receive this same selected address.
            async request({ client, tokens }) {
              if (!tokens.access_token)
                throw new Error("Missing GitHub access token");
              const profile = await client.userinfo(tokens.access_token);
              const email = await verifiedGitHubEmail(tokens.access_token);
              return { ...profile, email, email_verified: Boolean(email) };
            },
          },
        }),
        authorization: {
          params: {
            scope: "read:user user:email",
          },
        },
      }),
    );
  }

  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    providers.push(
      GoogleProvider({
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        allowDangerousEmailAccountLinking: true,
      }),
    );
  }

  if (env.FROM_EMAIL) {
    providers.push(
      EmailProvider({
        from: env.FROM_EMAIL,
        maxAge: EMAIL_SIGNIN_WINDOW_SECONDS,
        async sendVerificationRequest({ identifier: email, url, token }) {
          await sendSignUpEmail(email, token, url);
        },
        async generateVerificationToken() {
          return randomInt(36 ** SIGN_IN_CODE_LENGTH)
            .toString(36)
            .padStart(SIGN_IN_CODE_LENGTH, "0");
        },
      }),
    );
  }

  if (providers.length === 0 && process.env.SKIP_ENV_VALIDATION !== "true") {
    throw new Error("No auth providers found, need atleast one");
  }

  return providers;
}

/**
 * Options for NextAuth.js used to configure adapters, providers, callbacks, etc.
 *
 * @see https://next-auth.js.org/configuration/options
 */
export const authOptions: NextAuthOptions = {
  callbacks: {
    signIn: async ({ user, account, email, profile }) => {
      if (
        env.NEXT_PUBLIC_IS_CLOUD &&
        account?.type === "email" &&
        env.ADMIN_EMAIL &&
        normalizeSignInEmail(account.providerAccountId) ===
          normalizeSignInEmail(env.ADMIN_EMAIL)
      ) {
        return email?.verificationRequest
          ? emailVerificationRequestUrl()
          : false;
      }

      if (env.NEXT_PUBLIC_IS_CLOUD && account?.type === "oauth") {
        const linked = await findLinkedAccount(account);
        const verifiedEmail =
          profile &&
          "email_verified" in profile &&
          profile.email_verified === true
            ? profile.email?.toLowerCase()
            : undefined;
        if (linked) {
          if (
            verifiedEmail &&
            !("emailVerified" in user && user.emailVerified)
          ) {
            await recordVerifiedEmail(linked.userId, verifiedEmail);
          }
          return true;
        }

        // NextAuth decides between linking and registration after signIn.
        // Require proof for either path rather than racing its email lookup.
        if (!verifiedEmail || verifiedEmail !== user.email?.toLowerCase()) {
          return false;
        }
      }

      if (!(await canRegisterSelfHostedUser(user.email, account))) return false;

      if (email?.verificationRequest && account?.type === "email") {
        const identifier = account.providerAccountId;
        const domain = domainToASCII(
          identifier.slice(identifier.lastIndexOf("@") + 1).trim(),
        ).replace(/\.$/, "");
        if (
          isBlockedSignInDomain(domain) ||
          (await isEmailSignInRequestLimited(identifier)) ||
          !(await hasSignInMailRoute(domain)) ||
          (await isGlobalEmailSignInLimited(identifier))
        ) {
          return emailVerificationRequestUrl();
        }
        await prepareNewEmailSignInCode(identifier);
      }
      return true;
    },
    session: async ({ session, user }) => ({
      ...session,
      user: {
        ...session.user,
        id: user.id,
        ...(env.NEXT_PUBLIC_IS_CLOUD && {
          emailVerified: Boolean(user.emailVerified),
        }),
        isBetaUser: user.isBetaUser,
        isAdmin: await isPlatformAdmin({
          id: Number(user.id),
          email: user.email,
          emailVerified: Boolean(user.emailVerified),
        }),
        isWaitlisted: user.isWaitlisted,
      },
    }),
  },
  adapter: (() => {
    const prismaAdapter = PrismaAdapter(db);

    return {
      ...prismaAdapter,
      async createUser(user: AdapterUser) {
        if (env.NEXT_PUBLIC_IS_CLOUD) {
          if (!prismaAdapter.createUser) {
            throw new Error("Prisma adapter does not support user creation");
          }

          // NextAuth v4 also fires events.createUser and reports isNewUser
          // when linking by email. Only this adapter call inserts a new user.
          const invite = user.email
            ? await db.teamInvite.findFirst({
                where: { email: user.email },
                select: { id: true },
              })
            : null;
          const newUser = {
            ...user,
            isBetaUser: true,
            isWaitlisted: env.NODE_ENV !== "development" && !invite,
          };
          return prismaAdapter.createUser(newUser);
        }

        return db.$transaction(async (tx) => {
          // Acquire the lock before checking for the first user. Without this,
          // two concurrent callbacks could both observe an empty User table and
          // both create an account without an invitation.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SELF_HOSTED_REGISTRATION_LOCK_ID})`;

          const registeredUser = await tx.user.findFirst({
            select: { id: true },
          });

          if (registeredUser) {
            if (!user.email) {
              throw new SelfHostedRegistrationError();
            }

            const invite = await tx.teamInvite.findFirst({
              where: { email: user.email },
              select: { id: true },
            });

            if (!invite) {
              throw new SelfHostedRegistrationError();
            }
          }

          return tx.user.create({
            data: {
              name: user.name,
              email: user.email,
              emailVerified: user.emailVerified,
              image: user.image,
            },
          });
        });
      },
    } as Adapter;
  })(),
  pages: {
    signIn: "/login",
  },
  events: {
    linkAccount: async ({ user, account, profile }) => {
      if (!env.NEXT_PUBLIC_IS_CLOUD || account.type !== "oauth") return;
      logger.warn(
        { userId: user.id, provider: account.provider },
        "OAuth account linked",
      );
      // v4 fires linkAccount before creating a new session. For a link
      // initiated while signed in, it reuses the current database session.
      const jar = await cookies();
      const currentSession =
        jar.get("__Secure-next-auth.session-token")?.value ??
        jar.get("next-auth.session-token")?.value;
      await db.session.deleteMany({
        where: {
          userId: Number(user.id),
          ...(currentSession && { sessionToken: { not: currentSession } }),
        },
      });
      if (profile.email && profile.email === user.email) {
        await recordVerifiedEmail(Number(user.id), profile.email);
      }
    },
    createUser: async ({ user }) => {
      if (env.NEXT_PUBLIC_IS_CLOUD) return;
      await db.user.update({
        where: { id: user.id },
        data: { isBetaUser: true },
      });
    },
  },
  providers: getProviders(),
};

/**
 * Wrapper for `getServerSession` so that you don't need to import the `authOptions` in every file.
 *
 * @see https://next-auth.js.org/configuration/nextjs
 */
export const getServerAuthSession = () => getServerSession(authOptions);
