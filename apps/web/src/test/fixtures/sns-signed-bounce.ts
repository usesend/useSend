// Signed offline with a disposable RSA-2048 key and a self-signed test
// certificate. Keep the expected signatures independent of the verifier.
export const BOUNCE_CERT = `-----BEGIN CERTIFICATE-----
MIIDDDCCAfSgAwIBAgIUdmHWM2T329OjYXNuY8NjCAg9KJcwDQYJKoZIhvcNAQEL
BQAwJjEkMCIGA1UEAwwbc25zLnVzLWVhc3QtMS5hbWF6b25hd3MuY29tMB4XDTI2
MTIyNzAxNTc0NloXDTM2MTIyNDAxNTc0NlowJjEkMCIGA1UEAwwbc25zLnVzLWVh
c3QtMS5hbWF6b25hd3MuY29tMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKC
AQEAxAj4X8271LuMA1E5nG2OfDsQQF9Z2WD/rsNJTgObd9uJUYl0N21QZ2FIbyV2
4QIA4+4SY6nZognUhtHtzQ7eXblb026I8IrO7w+QJe8F8m3bx9KNgr+HCKNkJ6XM
n2+VSvSfflCfIV8R7N9b60eDbLHULkIQivdS/memmdTowJ7dkMPPgpqTZH3/H3Se
/EvKhb3wTkN7ti/ZfMvZ5rotYyD6fJswT8nMgY3Ma9WNvcf8DFBzDORAQtKY4gAQ
ZAFKC6EhBZASZxXBDnvvhIxtPTwmFnmt6Hf3zVEbFqWQ21tFjjZgGy0kT0i8VOAq
N6QnFZcMO6iOncuKNkTNEK72yQIDAQABozIwMDAdBgNVHQ4EFgQUHQhqg9Ms00Nz
16UN8Q6CXP3PBYwwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEA
kiFkqJON6pDY8DZebKSvkhNvLXbSn/w7tmvsCLhpgV/LqxHMZoYjucEGgzsVXXcT
wNfxwDPD6962LDrJr3vTKalYpoqsGgKwjding3lJo0yFhmXVGs911ZpOv5eY1r1E
5IZ3rlIFPCGFc7FezzAR7Ks0PrZC4q0+VWgFEScsBz62RGZvT3rtqhq1HGmQk1X8
D3z7BVzQ/qdI3uPAbEDMoNi5S+GGC7SH0UTg2FN1lC8K3PMMGTBEKry0jMNGwR7H
3p1BrTOaEwt6p1K/LdEh5yLL9kmuMJEW42fGuHodIg9Nyycr7rn1Inl5qUNVZiRe
VxAWAMiIiQQEEtL1x7IQ9Q==
-----END CERTIFICATE-----`;

const signatures = {
  "1": "bo/hh00ZkFztEGfUE9Id5K7qOQWRz9IN/3CuKSYs/mmC1Y9HmjQ/uaX6wfPywNClL6zmdHnYgUjDx8w46FyYPu5BImyTUWNyrCuo+dYcQWHi8ifq6P+b8j0NGRA6GCnld1iqe0er40vGuRt47omP6t/8iuyojGCJAnoj8xIYaXno/H3E5E3gdB6Ko1j6p2M6FuSJCuAzCMIsGueW2HKh70HBz3HSPzfcvBV68JdJtvLyVy1oSJONBZIrEQVH7aAhFha78z/8UXFVD29bD6sGcwmeU0mn7qC0ttU9VwRwtZSIEXd/kLO8TGv+DPuD6fRIY2ASJYRU+/KzMy+76oTgyw==",
  "2": "MQiTSJ05IUmE8U+IHH6pNojveHftDfsx+J+xMRNWe07WaHInjf6KJSyEknAArAVWzCd9klhIA918Ms+CJBSMpOxPV7dSjqdah0vb0maqQc0HyRRanOQsPw1BcNgLWw82LLYLZEGQfuIY7QF5uy8udOtE8nG+xN/cqKxSv75BVRkSzLnAmBn9+dfT/6IcDBT3NaJS2vgTax3JA0+RQNq4zVt7TT79W1QQFoZXhckt8so/vZvsS0qoQ3u472Oo8vo0m8o2qoLJCnJxQ+VAcmOC4nGh6CkDxq4K4S6Td9K3/s1/MhOwyz5NQiPz/ahS9N2Gq1jdm8YjXmLXdeV+935g7g==",
};

export function signedBounce(version: keyof typeof signatures) {
  return {
    Type: "Notification",
    MessageId: "22b80b92-fdea-4c2c-8f9d-bdfb0c7bf324",
    TopicArn: "arn:aws:sns:us-east-1:123456789012:my-topic",
    Message:
      '{"notificationType":"Bounce","bounce":{"bounceType":"Permanent"}}',
    Timestamp: "2026-12-01T00:54:06.655Z",
    SignatureVersion: version,
    Signature: signatures[version],
    SigningCertURL:
      "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-bounce.pem",
  };
}
