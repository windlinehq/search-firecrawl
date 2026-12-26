import { createPluginCliHost, startCore } from "@windline/core";
import type { CliPrompts } from "@windline/sdk";
import { expect, test } from "bun:test";
import { mkdir, mkdtempDisposable, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { provider } from "../src/provider";

const name = `windline-search-${provider.id}`;

async function install(home: string) {
  const plugins = join(home, "plugins");
  await mkdir(plugins);
  await symlink(resolve(import.meta.dir, ".."), join(plugins, name), "dir");
  return join(home, "config.toml");
}

function terminal(answers: string[], writes: string[], confirm?: () => boolean | Promise<boolean>) {
  const prompts: CliPrompts = {
    async select(message, choices) {
      const value = answers.shift();
      const answer = choices.find(choice => choice.value === value);
      if (!answer) throw new Error(`Unexpected choice for ${message}.`);
      return answer.value;
    },
    async text(message, options) {
      const answer = answers.shift();
      if (answer === undefined || options?.validate?.(answer)) throw new Error(`Unexpected input for ${message}.`);
      return answer;
    },
    async password(message, options) {
      if (message.startsWith("Windline secret reference"))
        expect(options?.validate?.("secret:fixture-key:mistyped-provider")).toContain("provider");
      const answer = answers.shift();
      if (answer === undefined || options?.validate?.(answer)) throw new Error(`Unexpected input for ${message}.`);
      return answer;
    },
    async multiselect() { throw new Error("Unexpected multiselect."); },
    async confirm(_message, initial) {
      expect(initial).toBe(false);
      if (!confirm) throw new Error("Unexpected confirmation.");
      return await confirm();
    },
  };
  return createPluginCliHost({
    interactive: true,
    prompts,
    io: { out: line => writes.push(line), err: line => writes.push(line) },
  });
}

test("setup help, noninteractive guards, menu, declined and confirmed edits", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "windline-search-setup-"));
  const config = await install(tmp.path);
  const original = `[${name}]\napiKeySecret = "secret:previous:test-vault"\nincludeDomains = ["example.test"]\n`;
  await writeFile(config, original);
  const core = await startCore({ home: tmp.path, cliInvocation: true, log() {} });
  try {
    const output: string[] = [];
    const host = terminal([], output);
    const piped = { ...host, interactive: false };
    const run = (args: string[], cli = host) => core.runPlugin(name, args, cli);
    expect(await run(["setup", "--help"], piped)).toBe(0);
    expect(output.join("\n")).toContain("interactive terminal");
    expect(await run(["setup"], piped)).toBe(2);
    expect(await run(["setup", "--json"])).toBe(2);
    expect(await run([], terminal(["__exit__"], output))).toBe(0);
    const chooseEnv = ["setup", "env", "SEARCH_TEST_API_KEY", provider.modes[1]!, "4"];
    expect(await run([], terminal([...chooseEnv], output, () => false))).toBe(0);
    expect(await readFile(config, "utf8")).toBe(original);

    expect(await run([], terminal(chooseEnv, output, async () => {
      expect(await readFile(config, "utf8")).toBe(original);
      expect(output.join("\n")).toContain("remove the configured secret reference");
      return true;
    }))).toBe(0);
    const values = (Bun.TOML.parse(await readFile(config, "utf8")) as Record<string, unknown>);
    expect(values[name]).toEqual({
      apiKeyEnv: "SEARCH_TEST_API_KEY", includeDomains: ["example.test"], mode: provider.modes[1], numResults: 4,
    });
  } finally {
    await core.stop();
  }
});

test("setup still saves search defaults without the file-only setup capability", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "windline-search-setup-"));
  const config = await install(tmp.path);
  await writeFile(config, `[${name}]\napiKeyEnv = "EXISTING_TEST_KEY"\n`);
  const core = await startCore({ home: tmp.path, log() {} });
  try {
    const output: string[] = [];
    const host = terminal([provider.defaultMode, "4"], output, () => true);
    expect(await core.runPlugin(name, ["setup"], host)).toBe(0);
    expect(output.join("\n")).toContain("Update Windline Core to edit file-only credential settings here.");
    expect((Bun.TOML.parse(await readFile(config, "utf8")) as Record<string, unknown>)[name]).toEqual({
      apiKeyEnv: "EXISTING_TEST_KEY", numResults: 4,
    });
  } finally {
    await core.stop();
  }
});

test("setup accepts a secret reference without displaying it and rejects a stale edit", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "windline-search-setup-"));
  const config = await install(tmp.path);
  const original = `[${name}]\nnumResults = 6\n`;
  await writeFile(config, original);
  const vault = join(tmp.path, "plugins", "test-vault");
  await mkdir(vault);
  await writeFile(join(vault, "windline.json"), JSON.stringify({
    name: "test-vault", entry: "index.js", provides: ["secret@1"],
  }));
  await writeFile(join(vault, "index.js"), 'export default { init() {}, scopes: { "secret@1": {} } };');
  const core = await startCore({ home: tmp.path, cliInvocation: true, log() {} });
  try {
    const output: string[] = [];
    const reference = "secret:fixture-key:test-vault";
    const args = ["reference", reference, provider.defaultMode, ""];
    const run = (approve: () => boolean | Promise<boolean>) => core.runPlugin(name, ["setup"], terminal([...args], output, approve));
    const concurrent = original + 'includeDomains = ["concurrent.test"]\n';
    expect(await run(async () => {
      await writeFile(config, concurrent);
      return true;
    })).toBe(1);
    expect(output.join("\n")).toContain("stale");
    expect(await readFile(config, "utf8")).toBe(concurrent);

    expect(await run(() => true)).toBe(0);
    expect((Bun.TOML.parse(await readFile(config, "utf8")) as Record<string, unknown>)[name]).toEqual({
      apiKeySecret: reference, includeDomains: ["concurrent.test"], numResults: 6,
    });
    expect(output.join("\n")).not.toContain(reference);
  } finally {
    await core.stop();
  }
});
