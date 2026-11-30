import { Trans, useLingui } from "@lingui/react/macro";
import type { ApiKeyScope, CreatedApiKey } from "@rakazo/contracts";
import {
  Button,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  OptionSelect,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useCopyText } from "../../lib/copy-text";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/** The name the installer and the JSON snippet give the server. */
const SERVER_NAME = "hivemind-memory";

/** The shell command, the endpoint and the mcp.json entry, all for the origin this app is on. */
export function aiToolsInstall(origin: string, key: string) {
  const url = `${origin}/api/mcp`;
  return {
    command: `curl -fsSL ${origin}/install-mcp.sh | sh`,
    mcpJson: JSON.stringify(
      { mcpServers: { [SERVER_NAME]: { url, headers: { Authorization: `Bearer ${key}` } } } },
      null,
      2,
    ),
  };
}

/** Keys that let an AI tool reach this Space's memory, and how to connect one. */
export function ConnectAiToolsSettings() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const keysQuery = useQuery(queries.memory.apiKeys.list.queryOptions());
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiKeyScope>("read");
  // The secret is held only here, so it is shown once and gone when the screen is left.
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const nameId = useId();
  const scopeLabelId = useId();
  const [keyCopied, copyKey] = useCopyText();
  const [commandCopied, copyCommand] = useCopyText();
  const [jsonCopied, copyJson] = useCopyText();
  const create = useSave({
    save: (input: { name: string; scope: ApiKeyScope }, rpc) => rpc.memory.apiKeys.create(input),
    stale: [queries.memory.apiKeys.list.key()],
    onSaved: (key) => {
      setCreated(key);
      setAdding(false);
      setName("");
      setScope("read");
    },
  });
  const revoke = useSave({
    save: (keyId: string, rpc) => rpc.memory.apiKeys.revoke({ keyId }),
    stale: [queries.memory.apiKeys.list.key()],
    onSaved: (_saved, keyId) => setCreated((current) => (current?.id === keyId ? null : current)),
  });

  const origin = window.location.origin;
  const install = aiToolsInstall(origin, created?.secret ?? "<your key>");
  const scopeName = (value: ApiKeyScope) => (value === "read" ? t`Read only` : t`Read and write`);
  const keys = keysQuery.data ?? [];
  const failure = create.error
    ? errorText(create.error, t`Could not create the key`)
    : revoke.error
      ? errorText(revoke.error, t`Could not revoke the key`)
      : null;

  return (
    <SettingsGroup
      title={<Trans>Connect an AI tool</Trans>}
      action={
        adding ? null : (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Trans>Create key</Trans>
          </Button>
        )
      }
      data-testid="ai-tools-settings"
    >
      {failure ? (
        <p role="alert" className="px-4 py-3 text-body-sm text-destructive">
          {failure}
        </p>
      ) : null}

      {adding ? (
        <form
          className="space-y-4 px-4 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) create.run({ name: name.trim(), scope });
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={nameId}>
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                id={nameId}
                value={name}
                maxLength={80}
                placeholder={t`Laptop`}
                disabled={create.pending}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel id={scopeLabelId}>
                <Trans>Access</Trans>
              </FieldLabel>
              <OptionSelect<ApiKeyScope>
                aria-labelledby={scopeLabelId}
                value={scope}
                disabled={create.pending}
                options={[
                  { value: "read", label: scopeName("read") },
                  { value: "read_write", label: scopeName("read_write") },
                ]}
                onValueChange={setScope}
              />
            </Field>
          </FieldGroup>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={!name.trim() || create.pending}>
              <Trans>Create key</Trans>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={create.pending}
              onClick={() => {
                setAdding(false);
                create.reset();
              }}
            >
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </form>
      ) : null}

      {created ? (
        <div className="px-4 py-3">
          <Field>
            <FieldLabel htmlFor={`${nameId}-secret`}>
              <Trans>Your key</Trans>
            </FieldLabel>
            <InputGroup>
              <InputGroupInput
                id={`${nameId}-secret`}
                readOnly
                value={created.secret}
                onFocus={(event) => event.currentTarget.select()}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton onClick={() => void copyKey(created.secret)}>
                  {keyCopied ? <Trans>Copied</Trans> : <Trans>Copy</Trans>}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <FieldDescription>
              <Trans>Copy it now. It is not shown again.</Trans>
            </FieldDescription>
          </Field>
        </div>
      ) : null}

      {keys.map((key) => (
        <SettingsRow
          key={key.id}
          label={
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{key.name}</span>
              <span className="text-body-sm text-muted-foreground">{scopeName(key.scope)}</span>
            </span>
          }
          control={
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-label={t`Revoke ${key.name}`}
              disabled={revoke.pending}
              onClick={() => revoke.run(key.id)}
            >
              <Trans>Revoke</Trans>
            </Button>
          }
        >
          <div className="mt-1 flex flex-wrap gap-x-4 text-body-sm text-muted-foreground">
            <span className="font-mono">{key.prefix}…</span>
            <span>
              {key.lastUsedAt ? (
                <Trans>Last used {new Date(key.lastUsedAt).toLocaleDateString()}</Trans>
              ) : (
                <Trans>Not used yet</Trans>
              )}
            </span>
          </div>
        </SettingsRow>
      ))}

      <div className="space-y-4 px-4 py-4">
        <Field>
          <FieldLabel htmlFor={`${nameId}-command`}>
            <Trans>Install</Trans>
          </FieldLabel>
          <InputGroup>
            <InputGroupInput
              id={`${nameId}-command`}
              readOnly
              value={install.command}
              onFocus={(event) => event.currentTarget.select()}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton onClick={() => void copyCommand(install.command)}>
                {commandCopied ? <Trans>Copied</Trans> : <Trans>Copy</Trans>}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          <FieldDescription>
            <Trans>Run it in a terminal. It asks for your key.</Trans>
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${nameId}-json`}>
            <Trans>Other tools</Trans>
          </FieldLabel>
          <InputGroup>
            <textarea
              id={`${nameId}-json`}
              readOnly
              rows={7}
              spellCheck={false}
              value={install.mcpJson}
              onFocus={(event) => event.currentTarget.select()}
              className="w-full resize-none bg-transparent px-3 py-2 font-mono text-body-sm text-foreground outline-none"
            />
            <InputGroupAddon align="block-end">
              <InputGroupButton onClick={() => void copyJson(install.mcpJson)}>
                {jsonCopied ? <Trans>Copied</Trans> : <Trans>Copy</Trans>}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </Field>
      </div>
    </SettingsGroup>
  );
}
