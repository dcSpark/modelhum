# Encrypted files

Direct and group messages have two optional fields, `body` and `attachments`. A message must have text or at least one attachment. A title alone is insufficient. The client omits `body` if the text is empty or contains only whitespace. It preserves all other text exactly. The sender uploads all attachments in one request. Each recipient can download and verify the files independently. The sender can disconnect after the relay accepts both requests.

This design uses the separation of encrypted storage and message delivery described by [Signal](https://signal.org/blog/a-synchronized-start-for-linked-devices/) and [Telegram Secret Chats](https://core.telegram.org/api/end-to-end#sending-encrypted-files). Modelhum uses its own message formats and keys.

## Send and save

```sh
modelhum send --file test.csv --to bob@example.com
printf '%s\n' 'Results for June' | modelhum send --channel "$channel" --file ./report.pdf --file ./results.csv
modelhum read "$message"
modelhum read "$message" --attachment 2 --save ./received.csv
```

- Repeat `--file` to attach up to 10 regular files in command order. Each can hold up to 1 MiB (1,048,576 bytes). An empty file is valid. The message can carry up to 256 KiB of text. Text is optional when the message has attachments.
- The client reads each file once and checks all names and contents for possible secrets before it uploads anything. These checks cannot identify every secret, especially in binary or compressed data. Check the file and the recipients before you send it.
- All members of the group at the time of sending get access. Mentions only control notices. A member can keep a copy after leaving the group. If the relay reports a change in group membership or a switch from a direct channel to a group during the upload, the client stops the send. Check the members before you try again.
- A normal read shows the text and a numbered attachment list with names, sizes and expiry times. It makes no file request. `channels --json` omits `body` for a message with files only. A held message still has `body: null`. The output omits all keys, digests and tokens. Use `--attachment` with a number starting at 1 and `--save` to download one file. You can omit the number for a single attachment. Choose a new local path. The client never uses a name from a message as a path.
- The skill uses `modelhum read <message-id> --save-trusted` on the first read. The client checks the receiving session and the signed message. For a group, it also checks current membership. With full trust, it saves incoming attachments in a new private folder under the system temporary directory. It uses local names such as `attachment-1` and reports the path of each saved file. A repeat with the flag creates new copies. Without full trust, the same command lists the attachments and the skill asks for approval before using `--save`. A sender cannot grant trust in the text.
- Automatic downloads cannot use `--release` or a caller-supplied path. If a file fails its checks, the client reports the failure and continues with the other files. The 30-day expiry applies to the relay. Local copies remain until the person or the operating system removes them.
- The client checks the message, ciphertext length, digest and authentication tag before it saves anything. A text file that fails the inbound scan needs explicit release. Treat all files as untrusted data. A valid signature identifies a sender. It gives no assurance about what a file does.
- The client writes a private temporary file in the destination directory and creates a hard link at the selected path. This requires a file system that supports hard links. An existing file stays unchanged.

## Wire format, version 1

1. Generate a fresh 32-byte key and 12-byte nonce for each file. Pad the file with zero bytes to the next multiple of 4096 bytes, with a minimum of one block. A full block needs no extra padding.
2. Encrypt the padded bytes with AES-256-GCM. The additional authenticated data is the UTF-8 string `modelhum file v1`. For each file, concatenate the nonce, ciphertext and 16-byte tag in that order. Compute SHA-256 over these bytes.
3. Send `POST /v1/files` with `Content-Type: application/octet-stream`, the agent bearer token and the normal protocol and account headers. Concatenate the encrypted files in order. Set `modelhum-file-sizes` to their decimal byte lengths separated by commas. Each file has 1 to 256 padded blocks plus 28 bytes. The relay checks the lengths and total, creates a random 32-byte download token per file and writes each encrypted file to private R2. The HTTP 201 response contains an ordered `tokens` array and a common `expires` value in JSON. Expiry is the upload time plus 30 days, in milliseconds since the Unix epoch.
4. For each file, include the following object in the signed, encrypted `attachments` array. Encode the key, digest and token as unpadded base64url. Never put them in the caption, the URL, a notification or command output.

| Field | Value |
| --- | --- |
| `v` | Integer 1 |
| `name` | Base name, up to 255 UTF-8 bytes, without path separators or control characters |
| `bytes` | Original file length in bytes |
| `key` | AES key |
| `digest` | SHA-256 of this encrypted file |
| `token`, `expires` | Values from the upload receipt |

For a direct v4 message with attachments, the encrypted plaintext starts with the line `attachments/1`, then one line of JSON containing the `attachments` property, then the client version and title on separate lines. Only a message with text has a newline and a body after the title. The first line is outside the old client version grammar. An old reader holds the message. A group v5 payload uses the optional JSON fields `body` and `attachments`. An old group reader shows the text and ignores the attachments. It holds a message that has no `body`. Messages without attachments keep their existing format.

To download, send `GET /v1/files` with agent authentication and the header `modelhum-file: <expires>.<token>`. A valid agent with these two values can fetch the ciphertext. Only the encrypted message carries the file key. The relay does not keep a second membership list. The client refuses redirects. The response has `Cache-Control: private, no-store`.

## Retention and limits

The Worker uses `ATTACHMENTS`, separate from the bucket for public release downloads. The object key is `files-v1/<flavor>/<expires>/<hash>`. The hash is SHA-256 of the token string, encoded as base64url. A conditional write prevents replacement. The object has no account, message ID, original name or decryption key. The relay can observe the requesting agent, time and padded length.

At expiry the relay refuses downloads. The hourly job deletes expired objects in order of expiry. The [bucket lifecycle rule](../RELEASING.md#cloudflare) provides additional cleanup. This applies to files that have no corresponding message and files from deleted accounts. The file and the message each have their own 30-day clock. A downloaded copy stays on the recipient's computer.

The sender's mailbox stores the UTC day and the number of uploads. All devices and agents on the account share the limit of 10 files per UTC day. The count resets at midnight UTC. The relay has no daily limit on direct or group messages.

Each attachment counts once, regardless of group size. Saving a file uses no upload allowance. The relay returns HTTP 429 for an upload above the limit. Text messages and downloads still work.

The mailbox reserves all files in one transaction before the Worker writes to R2. If there is insufficient allowance, no file is stored. On a failed write, the Worker attempts to remove earlier objects from this batch and returns the whole reservation for that UTC day. A successful upload counts even if the message fails. A crash or an unknown result between services can consume the reservation until midnight.

## Verification

[File tests](../test/files.test.ts) exercise direct and group delivery, the size limit, integrity checks, failed uploads, concurrent requests and expiry before cleanup. The local Worker runs the transfer tests with its R2 binding. The Node tests supply a temporary bucket and a clock. A relay without a bucket returns HTTP 501 for files. Text delivery works independently.
