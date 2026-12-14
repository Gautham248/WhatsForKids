# Privacy notice wording: the AI service that reads chat messages

**DRAFT. Not legal advice. The client must approve this wording, ideally with their own lawyer, before it is
published.** Written 2026-12-14 for decision Q7. The facts come from `providers.md` (Anthropic row and open items A1 to
A3). Where those items are still open, the wording below is the cautious version. Update it when Anthropic confirms.

## Where it goes

In the site's privacy notice, in the section that lists who we share data with. The short version can also sit next
to the chat box ("How we use your messages").

## Short version (next to the chat box)

> We read your message to find matching products. Most messages are read by our own rules. If our rules cannot
> understand a message, we send that message (and nothing that identifies you) to an AI service run by Anthropic, which
> turns it into search filters such as an age range and a budget. We do not keep your messages. Anthropic deletes them
> within 30 days, and keeps a message longer only if its safety systems flag it as misuse. [Full details](#)

## Full version (privacy notice)

> **The AI service that helps read chat messages**
>
> When you type a message into the chat, our own rules try to read it first. If they cannot, we send the message to
> Anthropic, PBC, which provides the Claude AI service, so it can turn the message into search filters (for example
> "ages 3 to 5", "under ₹1,000", "likes dinosaurs").
>
> *What we send:* only the message you just typed (at most 300 characters) and the search filters from earlier in the
> same chat. We do not send your name, email address, IP address, account, device or chat identifiers.
>
> *What comes back:* search filters only. The AI service never writes any of the text you see on our site.
>
> *What we keep:* we do not store your messages anywhere: not in our database, our logs or our error reports. We keep
> only the search filters (for example "ages 3 to 5"), never the words you typed.
>
> *What Anthropic keeps:* Anthropic says it deletes messages sent through its API within 30 days. If its automated
> safety systems flag a message as breaking its usage policy, it may keep that message for up to 2 years. Anthropic's
> commercial terms say it may not use our customers' messages to train its AI models.
>
> *Where it is processed:* [to be confirmed with Anthropic; do not publish until filled in].
>
> Please do not type personal details such as a child's name, school or address into the chat. The chat does not need
> them to find products.

## Rules for editing this wording

- Do not say "zero data retention", "never stored by anyone" or "deleted immediately". Zero data retention is not in
  place (open item A3). Our own systems store no message text; Anthropic's retention still applies.
- Do not name a processing region until Anthropic confirms it (open item A2).
- If Anthropic confirms that messages to this model are not retained by default (open item A1), or the client's
  organisation gets zero data retention, rewrite the "What Anthropic keeps" paragraph and update `providers.md` in the
  same change.
- Keep "the AI service never writes any of the text you see". It is a hard rule of the product (rule 3), enforced
  in code and tests.
