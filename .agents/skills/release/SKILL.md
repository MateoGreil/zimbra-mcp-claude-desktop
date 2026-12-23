---
name: release
description: Publish a new version of the .mcpb on Forgejo, then on GitHub.
disable-model-invocation: true
---

Forgejo (`git.greil.fr`) is the source. GitHub is its mirror: commits and tags reach it through Forgejo, and anything pushed directly to GitHub gets overwritten. The mirror does not carry releases, so they are created on both sides.

## 1. Pick the version

Read the commits since the last tag (`git log $(git describe --tags --abbrev=0)..HEAD`) and pick the number from the effect on the person using the extension:

- **patch**: fix, dependencies;
- **minor**: new tool or new optional setting;
- **major**: setting to re-enter, tool removed or renamed.

A number given by the user wins. With no existing tag, publish the current `package.json` version and go to step 3.

## 2. Bump

`npm version <x.y.z> --no-git-tag-version` also updates `bundle/manifest.json`. Commit the three modified files as `🔖 Release v<x.y.z>`.

## 3. Write the notes

In English, for a non-developer, in a temporary file outside the repository: what changes for them, then how to update (absolute GitHub link to `INSTALLATION.md`). Every user-visible commit is covered.

## 4. Check what becomes public

Read all of `git diff <last tag>..HEAD`, or the whole repository for a first release. Done when you have verified there is no secret, real email address, client name, private IP or personal path, and `git log --format='%ae %ce' | sort -u` shows only `noreply` addresses.

## 5. Get approval

Show the version, the notes and the result of the check, then wait for explicit approval: a public release can be downloaded within the minute. A request that already names the version to publish counts as approval.

## 6. Publish

Push `main` to `origin`, then run `scripts/release.sh <notes file>`. Docker must be running. The script tests, tags, publishes on Forgejo, waits for the mirror, publishes on GitHub and compares both files.

On failure, fix the cause and rerun the same command: it resumes where it stopped. If the code has to change after the tag was pushed, start again from step 1 with a new version.

Done when the script prints the checksum and both links. Give them to the user, GitHub first.
