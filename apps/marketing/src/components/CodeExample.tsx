import { Button } from "@usesend/ui/src/button";
import { CodeBlock } from "@usesend/ui/src/code-block";
import { CodeBlockWithCopy } from "@usesend/ui/src/code-block-with-copy";
import { CodeExampleClient } from "./CodeExampleClient";

const TS_CODE = `import { UseSend } from "usesend-js";

const usesend = new UseSend("us_12345");

usesend.emails.send({
  to: "hello@acme.com",
  from: "hello@company.com",
  subject: "useSend email",
  html: "<p>useSend is the best open source product to send emails</p>",
  text: "useSend is the best open source product to send emails",
});`;

const PY_CODE = `from usesend import UseSend

client = UseSend("us_12345")

data, err = client.emails.send({
    "to": "hello@acme.com",
    "from": "hello@company.com",
    "subject": "useSend email",
    "html": "<p>useSend is the best open source product to send emails</p>",
    "text": "useSend is the best open source product to send emails",
})

print(data or err)`;

const GO_CODE = `package main

import (
    "fmt"
    "io"
    "net/http"
    "strings"
)

func main() {
    url := "https://app.usesend.com/api/v1/emails"

    payload := strings.NewReader("{\n     \\"to\\": \\"hello@acme.com\\",\n     \\"from\\": \\"hello@company.com\\",\n     \\"subject\\": \\"useSend email\\",\n     \\"html\\": \\"<p>useSend is the best open source product to send emails</p>\\",\n     \\"text\\": \\"useSend is the best open source product to send emails\\"\n    }")

    req, _ := http.NewRequest("POST", url, payload)
    req.Header.Add("Content-Type", "application/json")
    req.Header.Add("Authorization", "Bearer us_12345")

    res, _ := http.DefaultClient.Do(req)
    defer res.Body.Close()

    body, _ := io.ReadAll(res.Body)
    fmt.Println(res)
    fmt.Println(string(body))
}`;

const PHP_CODE = `<?php

$ch = curl_init('https://app.usesend.com/api/v1/emails');
curl_setopt_array($ch, [
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [
    'Content-Type: application/json',
    'Authorization: Bearer us_12345',
  ],
  CURLOPT_POST => true,
  CURLOPT_POSTFIELDS => json_encode([
    'to' => 'hello@acme.com',
    'from' => 'hello@company.com',
    'subject' => 'useSend email',
    'html' => '<p>useSend is the best open source product to send emails</p>',
    'text' => 'useSend is the best open source product to send emails',
  ]),
]);

$response = curl_exec($ch);
if ($response === false) {
  echo 'cURL error: ' . curl_error($ch);
} else {
  echo $response;
}
curl_close($ch);`;

export function CodeExample() {
  const languages = [
    {
      key: "ts",
      label: "TypeScript",
      shiki: "typescript" as const,
      code: TS_CODE,
    },
    {
      key: "py",
      label: "Python",
      shiki: "python" as const,
      code: PY_CODE,
    },
    {
      key: "go",
      label: "Go",
      shiki: "go" as const,
      code: GO_CODE,
    },
    {
      key: "php",
      label: "PHP",
      shiki: "php" as const,
      code: PHP_CODE,
    },
  ];

  return (
    <section className="py-16 sm:py-20">
      <div className="mx-auto max-w-6xl px-6">
        <div className="text-center">
          <div className="mb-2 text-sm uppercase tracking-wider text-primary">
            Developers
          </div>
          <p className="mt-1 text-xs sm:text-sm text-muted-foreground max-w-2xl mx-auto">
            Typed SDKs and simple APIs, so you can focus on product not
            plumbing.
          </p>
        </div>

        <div className="mt-8 overflow-hidden">
          <CodeExampleClient
            languages={languages.map(({ key, label, code, shiki }) => ({
              key,
              label,
              panel: (
                <CodeBlockWithCopy code={code}>
                  <CodeBlock
                    lang={shiki}
                    className="overflow-x-auto p-4 rounded-[10px]"
                  >
                    {code}
                  </CodeBlock>
                </CodeBlockWithCopy>
              ),
            }))}
          />
        </div>

        <div className="mt-6 flex items-center justify-center gap-3">
          <Button size="lg" className="px-6">
            <a
              href="https://docs.usesend.com"
              target="_blank"
              rel="noopener noreferrer"
            >
              Read the docs
            </a>
          </Button>
        </div>
      </div>
    </section>
  );
}

export default CodeExample;
