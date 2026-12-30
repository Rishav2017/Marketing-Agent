# Approved Answers

Answers common questions in your subreddit with words your team approved beforehand. For
companies that moderate their own community. It works in the subreddit where you install it and
nowhere else.

## What it does
- Compares each new post with your list of approved questions.
- If one matches closely, it replies with the approved answer, word for word. No AI writes or
  chooses anything.
- If none matches, it does not reply. The post goes on a list for you.
- It answers a comment only if the comment calls it by its account name, for example
  "u/approved-answers how do I reset my password?".
- Every reply says that it comes from an app and which company runs it.

It never votes, sends messages, posts as a user or contacts other servers.

## Set it up
You need the moderator right "Everything" to install it, and "Everything" or "Config" for steps 2 to 4.

1. Install the app. It starts switched off.
2. In Reach Copilot, open Integrations, then Subreddit app. Approve your answers and copy them.
3. In your subreddit's menu, choose **FAQ app: load approved answers**. Paste, read every answer
   and accept them.
4. Choose **FAQ app: start answering**.

When you change answers in Reach Copilot, repeat steps 2 and 3.

## Control it
- **FAQ app: pause now** stops all answers at once. Any moderator can use it, from the menu of the
  subreddit, a post or a comment.
- **FAQ app: log and waiting questions** shows what it answered and what it left to you.
- In the app's settings you choose how closely a question must match (85 of 100 at first) and how
  many answers it may post in an hour (5 at first). It answers at most three times a day in one
  thread.
- Remove a wrong answer like any other comment. Readers can report it to you.

## Data
The app keeps ids of posts and comments with the time and the result, for 30 days. It does not
store what people wrote or their names. When a post or comment is deleted, its entry goes too.

## For developers
    npm ci
    npm run typecheck && npm test && npm run build

The rules behind the design are in `reach-copilot/docs/own-subreddit-app.md` of the repository.
