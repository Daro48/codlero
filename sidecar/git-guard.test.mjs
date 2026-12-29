import assert from "node:assert/strict";
import { test } from "node:test";
import { changesHistory } from "./git-guard.mjs";

test("erkennt Befehle, die committen oder pushen", () => {
  for (const command of [
    "git commit -m 'Fertig'",
    "git push",
    "git push;",
    "npm test && git add -A && git commit -am x",
    "cd src; git   push origin main",
    "git -C 'D:/Mein Projekt' commit -m x",
    'git -c user.name="A B" -c user.email=a@b.de commit',
    "git --no-pager --git-dir=.git --work-tree . commit",
    "git.exe commit",
    '& "C:\\Program Files\\Git\\bin\\git.exe" push',
    'bash -c "git commit -m x"',
    "git `\r\n  commit -m x",
    "git \\\n  push",
    "git merge feature",
    "git pull --rebase",
    "git cherry-pick abc",
    "git commit-tree abc",
  ]) {
    assert.equal(changesHistory(command), true, command);
  }
});

test("lässt andere Befehle in Ruhe", () => {
  for (const command of [
    "git status",
    "git log --grep commit",
    "git diff HEAD -- push.ts",
    "git add -A",
    "git show commit",
    "git -C push status",
    "git merge-base HEAD main",
    "git commit-graph verify",
    "legit commit",
    "npm run push",
    "git status; npm run commit",
    "",
    undefined,
    5,
  ]) {
    assert.equal(changesHistory(command), false, String(command));
  }
});

test("bleibt auch bei absurd langen Befehlen schnell", () => {
  const start = performance.now();
  changesHistory(`git ${"-c ".repeat(5000)}x`);
  changesHistory(`git ${"--git-dir ".repeat(5000)}x`);
  changesHistory(`git -c ${"a".repeat(50000)}"`);
  assert.ok(performance.now() - start < 1000);
});
