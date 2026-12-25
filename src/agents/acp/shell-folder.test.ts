import { expect, test } from "bun:test"
import { mayMove, shellFolder } from "./shell-folder.ts"

test("a command that may leave the shell elsewhere is seen, also where it hides the word", () => {
  const moves = [
    "cd x",
    "npm test && cd ..",
    'c\\d x && "cd" y',
    "A=cd; $A x",
    "`x` y",
    ". env.sh",
    "f() { :; }",
    "z x",
    "c\\\nd /other",
    "# a\\\ncd /other",
  ]
  expect(moves.filter((command) => !mayMove(command))).toEqual([])
  const stays = ["rm -f ./*", 'git -C ../x commit -m "a b"', "docker exec a b", "echo $HOME", "ls | grep cd-rom"]
  expect(stays.filter(mayMove)).toEqual([])
})

test("commands that run side by side leave no sure folder unless all ran in the same", () => {
  const shell = shellFolder("/p")
  const ran = (id: string, at: string) => {
    shell.saw(id, "ls", at)
    shell.ended(id, true)
  }
  shell.saw("a", "ls", null)
  shell.saw("b", "ls", null)
  // `a` is asked about while `b` waits, `b` while `a` may not have started.
  expect([shell.before("a"), shell.before("b")]).toEqual(["/p", null])
  ran("a", "/p")
  ran("b", "/p")
  expect(shell.before("c")).toBe("/p")
  shell.saw("c", "ls", "/other")
  shell.saw("d", "ls", "/p")
  expect(shell.before("d")).toBeNull()
  shell.ended("c", true)
  shell.ended("d", true)
  expect(shell.before("e")).toBeNull()
  ran("e", "/other")
  expect(shell.before("f")).toBe("/other")
  // Refused ahead of its start.
  shell.saw("f", "cd /", null)
  shell.ended("f", false)
  expect(shell.before("g")).toBe("/other")
  shell.saw("g", "ls", "/other")
  shell.ended("g", false)
  expect(shell.before("h")).toBeNull()
})
