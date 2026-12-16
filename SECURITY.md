# Security

Controller Lite holds API keys that control agents and can spend their crystal.
Please treat anything that could expose a key, a control session or someone's
agents as private until it is fixed.

## Reporting a problem

Use **Security → Report a vulnerability** on this repository's GitHub page. Only
the maintainer sees it. Please do not open a public issue.

Say what can be done with it, how to make it happen, and which version you saw
it in. Leave real keys out: a made-up one shows the problem just as well.

This is one person's spare-time project, so there is no promised reply time and
no bounty. Fixes go into the newest version only.

## If you leaked your own key

Treat it as stolen: what was public may have been copied, so deleting the post is
not enough. Get the key replaced or cancelled through your Midnight City account,
or ask the game's team if you cannot see how. Then delete the post.

## What counts

- a key, password or session readable by someone who should not read it;
- a page or site that can make Lite act without you;
- a way past the password on a server open to a network;
- a build that carries someone's `.env` or data folder.

Known and accepted, with the reasons in the README's
[security model](README.md#security-model): keys are stored unencrypted, readable
by your user alone, everywhere but the Windows app, and a program already
running as you can read what you can.
