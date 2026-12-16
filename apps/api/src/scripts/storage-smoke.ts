import { Files } from "files-sdk";
import { neon } from "files-sdk/neon";

const required = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_ENDPOINT_URL_S3", "AWS_REGION"];
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) {
  throw new Error(`Missing env: ${missing.join(", ")}. Run \`neon deploy\` first.`);
}

const files = new Files({ adapter: neon({ bucket: "uploads" }) });

const key = `smoke-test/hello-${Date.now()}.txt`;
const content = `Hello from POS storage smoke test at ${new Date().toISOString()}\n`;

await files.upload(key, content, { contentType: "text/plain; charset=utf-8" });
console.log(`uploaded: ${key}`);

const listing = await files.list({ prefix: "smoke-test/" });
console.log("list:", JSON.stringify(listing, null, 2));

const file = await files.download(key);
const text = new TextDecoder().decode(await file.arrayBuffer());
console.log("read back:", JSON.stringify(text));
console.log(text === content ? "OK: content matches" : "MISMATCH: content differs");
