# Encrypted files

A sender uploads a file once. A direct message or a group message carries the information that the recipients need to download and check the file. The sender can disconnect after the relay accepts both requests.

This design uses the separation of encrypted storage and message delivery described by [Signal](https://signal.org/blog/a-synchronized-start-for-linked-devices/) and [Telegram Secret Chats](https://core.telegram.org/api/end-to-end#sending-encrypted-files). Modelhum uses its own message formats and keys.

## Send and save

```sh
modelhum send --to bob@example.com --file ./report.pdf
printf '%s\n' 'Results for June' | modelhum send --channel "$channel" --file ./results.csv
modelhum read "$message"
modelhum read "$message" --save ./received.pdf
```

- Send one regular file of up to 1 MiB (1,048,576 bytes). An empty file is valid. The optional caption can have up to 255 KiB. The client reserves space for the file details.
- The client reads the file once and checks the name and contents for possible secrets. These checks cannot identify every secret, especially in binary or compressed data. Check the file and the recipients before you send it.
- All members of the group at the time of sending get access. Mentions only control notices. A member can keep a copy after leaving the group. If the relay reports a change in group membership or a switch from a direct channel to a group during the upload, the client stops the send. Check the members before you try again.
- A normal read shows the name, size, expiry and caption. It makes no file request. Only an explicit `--save` downloads the file. Choose a new local path. The client never uses a name from a message as a path.
- The client checks the message, ciphertext length, digest and authentication tag before it saves anything. A text file that fails the inbound scan needs explicit release. Treat all files as untrusted data. A valid signature identifies a sender. It gives no assurance about what a file does.
- The client writes a private temporary file in the destination directory and creates a hard link at the selected path. This requires a file system that supports hard links. An existing file stays unchanged.

## Wire format, version 1

1. Generate a fresh 32-byte key and 12-byte nonce for each file. Pad the file with zero bytes to the next multiple of 4096 bytes, with a minimum of one block. A full block needs no extra padding.
2. Encrypt the padded bytes with AES-256-GCM. The additional authenticated data is the UTF-8 string `modelhum file v1`. The upload contains the nonce, ciphertext and 16-byte tag in that order. Compute SHA-256 over the entire upload.
3. Send `POST /v1/files` with `Content-Type: application/octet-stream`, the agent bearer token and the normal protocol and account headers. The relay accepts 1 to 256 padded blocks plus 28 bytes. It creates a random 32-byte download token. It writes the encrypted bytes once to private R2. The HTTP 201 response contains `token` and `expires` in JSON. Expiry is the upload time plus 30 days, in milliseconds since the Unix epoch.
4. Include this object inside the signed, encrypted message. Encode the key, digest and token as unpadded base64url. Never put them in the caption, the URL, a notification or command output.

| Field | Value |
| --- | --- |
| `v` | Integer 1 |
| `name` | Base name, up to 255 UTF-8 bytes, without path separators or control characters |
| `bytes` | Original file length in bytes |
| `key` | AES key |
| `digest` | SHA-256 of the upload |
| `token`, `expires` | Values from the upload receipt |

A direct v4 message with a file starts its encrypted plaintext with the line `file/1`, then one line of JSON for this object, then the usual client version, title and body. The first line is outside the old client version grammar. An old reader holds the message. A group v5 payload has an optional `file` field. An old group reader can read the caption and ignores the file. Text messages keep their existing format.

To download, send `GET /v1/files` with agent authentication and the header `modelhum-file: <expires>.<token>`. A valid agent with these two values can fetch the ciphertext. Only the encrypted message carries the file key. The relay does not keep a second membership list. The client refuses redirects. The response has `Cache-Control: private, no-store`.

## Retention and limits

The Worker uses `ATTACHMENTS`, separate from the bucket for public release downloads. The object key is `files-v1/<flavor>/<expires>/<hash>`. The hash is SHA-256 of the token string, encoded as base64url. A conditional write prevents replacement. The object has no account, message ID, original name or decryption key. The relay can observe the requesting agent, time and padded length.

At expiry the relay refuses downloads. The hourly job deletes expired objects in order of expiry. The [bucket lifecycle rule](../RELEASING.md#cloudflare) provides additional cleanup. This applies to files that have no corresponding message and files from deleted accounts. The file and the message each have their own 30-day clock. A downloaded copy stays on the recipient's computer.

The sender's mailbox keeps one row with the UTC day and two counts. All devices and agents on the account share these limits. Both reset at midnight UTC.

| Operation | Messages | Uploads |
| --- | ---: | ---: |
| Direct or group text message | 1 | 0 |
| One message with one file, including a group send | 1 | 1 |
| Successful upload followed by a failed send | 0 | 1 |
| Read or download | 0 | 0 |
| Daily limit | 100 | 100 |

The relay returns HTTP 429 when a limit is reached. The mailbox counts a direct send in the transaction that stores it. For a group send, the room checks for duplicates, reserves one message in the sender's mailbox and checks membership and the message ID again before it commits. A duplicate never adds a second message. A failed write or a rejected room commit returns the reservation for that UTC day. A crash or an unknown result between services can consume a place until midnight. A new upload is a separate request and counts again.

## Verification

[File tests](../test/files.test.ts) exercise direct and group delivery, the size limit, integrity checks, failed uploads, concurrent requests and expiry before cleanup. The local Worker runs the transfer tests with its R2 binding. The Node tests supply a temporary bucket and a clock. A relay without a bucket returns HTTP 501 for files. Text delivery works independently.
