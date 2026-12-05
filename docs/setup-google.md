# Google set-up for the mail layer and Chat app

What the Workspace admin does once. Secrets created here go into Doppler, never into this repository.

## 1. Google Cloud project (Claude runs these after the admin signs in to gcloud)

- Create project `hindsight-build` under the Workspace organization.
- Enable APIs: Google Chat API, Gmail API, Workspace Events API, Cloud Storage.
- Create service account `mail-layer`. Its key goes to Doppler as `GOOGLE_SERVICE_ACCOUNT_JSON`.
- New Google organizations block service account keys by default. The owner chose one key, so key creation is allowed on this project only (both `iam.disableServiceAccountKeyCreation` constraints set to not enforced at project level). The rest of the organization keeps the block. Rotate the key by creating a new one, updating Doppler, then deleting the old one.
- Note the project number: it is the audience Google Chat signs its requests for (`CHAT_AUDIENCE`).

## 2. Chat app (console only: APIs and Services > Google Chat API > Configuration)

- App name: Hindsight. Avatar: the Hindsight mark. Description: Drafts, approvals and alerts.
- Interactive features: on. Receive one-to-one messages and join spaces: on.
- Connection: HTTP endpoint URL of the mail service (`https://<service>/api/chat`).
- Authentication audience: project number.
- Visibility: everyone in the domain.

## 3. Google Admin (admin.google.com)

- Apps > Google Workspace > Google Chat: allow the Hindsight app for the domain.
- Security > API controls > Domain-wide delegation: add the service account's client ID with these scopes:
  - `https://www.googleapis.com/auth/gmail.compose` (create drafts for the person who will send)
  - `https://www.googleapis.com/auth/gmail.readonly` (copy sent mail into the brain)
  - `https://www.googleapis.com/auth/chat.messages.readonly` (record chats, after the staff notice)
- Apps > Gmail > Routing: a rule that adds the log address as a recipient on mail sent from the four Groups (outbound copy). The inbound copy rule already exists.
- Each person who replies from Gmail: "Send mail as" the Group addresses.

## 4. Chat spaces

- Create spaces Orders, Support, Accounts, Hello, and Build in public. Add the Hindsight app and all staff.
- Space ids go to Doppler as `CHAT_SPACE_ORDERS`, `CHAT_SPACE_SUPPORT`, `CHAT_SPACE_ACCOUNTS`, `CHAT_SPACE_HELLO`, `CHAT_SPACE_BUILD`.

## To confirm during set-up

- The exact Chat event format our endpoint receives (classic Chat app events are assumed in `services/mail/src/chat.js`).
- Whether recording direct messages needs Vault exports rather than the Chat API on Business Plus.
