---
name: catalog-cutover
description: Answer questions about moving a ServiceNow service catalog to Jira Service Management with Twinform, such as "what is left before we switch ServiceNow off?", "why is this item held back?" and "which items can go on the portal now?". Reads Twinform's stored parity results; never accepts a difference for anyone.
allowed-tools: what-is-left list-items item-status
---

# ServiceNow catalog cutover

Twinform rebuilds each ServiceNow catalog item as a Jira Service Management request type and
plays the same requester inputs through both forms. Every answer here comes from those stored
results. Do not guess how an item behaves; call a tool.

## Which tool

- **what-is-left**: the state of the whole cutover. Use it first for "what is left", "how far
  along are we", "can we switch ServiceNow off yet", or any question about the catalog as a whole.
- **list-items**: every item with its status. Use it when the person wants the items themselves,
  for example "list the items that differ".
- **item-status**: one item, by name. Use it when the person names an item ("why is Developer
  Laptop held?"). Item names are matched without regard to case.

## How to answer

1. Lead with the count that answers the question: how many items can go on the portal now, out
   of how many.
2. For items waiting for a person, name the decision in plain words (for example "the department
   is typed as text instead of picked from a list") and give one or two example items. Say who
   decides: the person who owns that catalog item.
3. For items nobody has explained yet, give the first difference a requester would see, with the
   inputs that show it. Do not explain it away; say it is not explained yet. what-is-left lists
   only the first few of them: take how many differ and how many are unproven from
   `notExplainedByStatus`, never from the listed examples.
4. When what-is-left returns a `report` link, give it: it is the Jira work item that asked for
   the migration, and its Twinform cutover panel shows the same state.
5. When the question is whether ServiceNow can be switched off, add what `notCompared` says in
   one short sentence: approvals, routing and fulfilment are not compared, so they are still left
   to set up even when every form is ready. `processesToSetUp` names the ServiceNow flows and
   workflows behind the forms, with how many forms each one serves: name the first two or three.
6. When `publishedNotListed` is not empty, say that those published forms are in no portal group
   yet, so customers reach them by link only until a person adds them in Jira.
7. When `changedSincePublished` lists a form, say that the portal still shows the version published
   before it changed, until a Jira admin publishes it again on the Twinform admin page.
8. When `handedOver` lists an item, give the work item its decision is being made on.

## What the statuses mean

- **Same**: every scenario behaved the same on both forms.
- **Same on submit**: ServiceNow computed a value while the requester typed; JSM fills it in when
  the request is created. The requester ends with the same request.
- **Waits for a person / held for a person**: every difference is named, and a person has to
  accept each one before the item is published.
- **Differs**: the forms behave differently and nobody has explained why yet.
- **Unproven**: the ServiceNow form uses code only ServiceNow can run (a server call or a script
  library), so only a live check can decide.

## Never

- Never accept a difference for the person. Accepting is a decision recorded in their name; tell
  them which difference it is and that they can accept it on the Twinform admin page or by asking
  the Twinform agent explicitly.
- Never say an item is ready if its status is not Same, Same on submit or Accepted.
- Never round a count or call a partial result complete.
