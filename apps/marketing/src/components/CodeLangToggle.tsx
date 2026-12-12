"use client";

import { useState, type Dispatch } from "react";
import Image from "next/image";
import { Button } from "@usesend/ui/src/button";

export type LangItem = {
  key: string;
  label: string;
};

export function LangToggle({
  languages,
  active,
  onActiveChange,
}: {
  languages: LangItem[];
  active: string;
  onActiveChange: Dispatch<string>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 justify-center">
      {languages.map((l) => (
        <Button
          key={l.key}
          size="sm"
          variant="outline"
          className={
            "px-3 bg-transparent hover:bg-transparent hover:text-inherit " +
            (active === l.key
              ? "border-primary"
              : "border-input")
          }
          aria-pressed={active === l.key}
          aria-label={l.label}
          onClick={() => onActiveChange(l.key)}
        >
          <span className="inline-flex items-center">
            <LangIcon kind={l.key} className="h-4 w-4 mr-1" /> {l.label}
          </span>
        </Button>
      ))}
    </div>
  );
}

function LangIcon({ kind, className = "h-4 w-4" }: { kind: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" className={className} role="img">
        <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.2" />
      </svg>
    );
  }
  if (kind === "ts")
    return (
      <Image
        src="/typescript.svg"
        alt="TypeScript logo"
        width={16}
        height={16}
        className={className}
        priority={false}
        onError={() => setFailed(true)}
      />
    );
  if (kind === "py")
    return (
      <Image
        src="/python.svg"
        alt="Python logo"
        width={16}
        height={16}
        className={className}
        priority={false}
        onError={() => setFailed(true)}
      />
    );
  if (kind === "go")
    return (
      <Image
        src="/go.svg"
        alt="Go logo"
        width={16}
        height={16}
        className={className}
        priority={false}
        onError={() => setFailed(true)}
      />
    );
  if (kind === "php")
    return (
      <Image
        src="/php.svg"
        alt="PHP logo"
        width={16}
        height={16}
        className={className}
        priority={false}
        onError={() => setFailed(true)}
      />
    );
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} role="img">
      <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.2" />
    </svg>
  );
}

export default LangToggle;
