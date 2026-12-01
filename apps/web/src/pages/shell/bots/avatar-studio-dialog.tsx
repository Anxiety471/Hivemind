import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { BotAvatarSet } from "@rakazo/contracts";
import { resolveBotAvatarSet } from "@rakazo/contracts";
import {
  botLookState,
  botLookWithColor,
  botLookWithShape,
  SHIPPED_BOT_AVATAR_SHAPE_KEYS,
} from "@rakazo/core";
import {
  BOT_COLORS,
  BotAvatar,
  BotShapePreview,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  defaultBotAvatarValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@rakazo/ui-web";
import { Button } from "@rakazo/ui-web/components/ui/button";
import { Check, Loader2, Upload, X } from "lucide-react";
import type { ClipboardEvent, DragEvent } from "react";
import { useRef, useState } from "react";

/**
 * The shape grid and color row for a bot's look. With `organicIdentities`, the grid also offers
 * the organic body each identity draws (for a bot that has no id yet); without them, "Default"
 * restores the bot's own organic body.
 */
export function BotLookPicker({
  value,
  identity,
  organicIdentities,
  avatarSet = "organic",
  onAvatarSetChange,
  onChange,
}: {
  value: string;
  identity?: string;
  organicIdentities?: readonly string[];
  avatarSet?: BotAvatarSet;
  onAvatarSetChange?: (set: BotAvatarSet, value: string) => void;
  onChange: (value: string, identity?: string) => void;
}) {
  const {
    photo,
    shapeIndex,
    color: currentColor,
    defaultLook: isDefaultLook,
  } = botLookState(value);

  return (
    <div className="space-y-4">
      {/* Only one bot's own editor overrides the account's set; a new bot takes the default. */}
      {onAvatarSetChange ? (
        <Tabs
          value={avatarSet}
          onValueChange={(next) =>
            onAvatarSetChange(resolveBotAvatarSet(next), defaultBotAvatarValue(value))
          }
        >
          <TabsList className="w-full" aria-label={t`Icon set`}>
            <TabsTrigger value="organic" className="flex-1">
              <Trans>Original</Trans>
            </TabsTrigger>
            <TabsTrigger value="rakazo" className="flex-1">
              <Trans>Rakazo</Trans>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}
      {avatarSet === "organic" ? (
        <div>
          {organicIdentities ? null : (
            <div className="mb-2 flex items-center justify-between">
              <div className="text-caption font-medium tracking-wider text-muted-foreground uppercase">
                <Trans>Shape</Trans>
              </div>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                data-testid="avatar-studio-default"
                aria-pressed={isDefaultLook}
                onClick={() => {
                  const next = defaultBotAvatarValue(value);
                  if (next !== value) onChange(next);
                }}
                className={`px-3 py-1 text-label font-medium transition-colors ${
                  isDefaultLook
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Trans>Default</Trans>
              </Button>
            </div>
          )}
          <div
            className={`grid place-items-center gap-2 ${organicIdentities ? "grid-cols-4 sm:grid-cols-8 sm:gap-1" : "grid-cols-4"}`}
          >
            {organicIdentities?.map((organicIdentity, index) => (
              <BotShapePreview
                key={organicIdentity}
                identity={organicIdentity}
                label={t`Shape ${index + 1}`}
                color={currentColor}
                selected={isDefaultLook && identity === organicIdentity}
                onClick={() => onChange(currentColor, organicIdentity)}
              />
            ))}
            {SHIPPED_BOT_AVATAR_SHAPE_KEYS.map((key, index) => (
              <BotShapePreview
                key={key}
                shapeIndex={index}
                color={currentColor}
                selected={shapeIndex === index}
                onClick={() => onChange(botLookWithShape(currentColor, index))}
              />
            ))}
          </div>
        </div>
      ) : null}

      <div>
        {organicIdentities ? null : (
          <div className="mb-2 text-caption font-medium tracking-wider text-muted-foreground uppercase">
            <Trans>Color</Trans>
          </div>
        )}
        <div className="grid grid-cols-6 place-items-center gap-2">
          {BOT_COLORS.map((color) => {
            const selected = currentColor.toLowerCase() === color.toLowerCase() && !photo;
            return (
              <button
                key={color}
                type="button"
                onClick={() => onChange(botLookWithColor(value, color))}
                aria-label={t`Color ${color}`}
                aria-pressed={selected}
                className={`size-6 rounded-full border transition-transform hover:scale-110 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                  selected
                    ? "scale-105 border-transparent ring-2 ring-foreground ring-offset-2 ring-offset-popover"
                    : "border-border"
                }`}
                style={{ backgroundColor: color }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

export interface AvatarStudioProps {
  value: string;
  identity?: string;
  status?: string;
  avatarSet?: BotAvatarSet;
  onChange: (value: string, avatarSet?: BotAvatarSet) => void;
}

/** Shape, color, or an uploaded picture (GIFs stay animated) for a bot's avatar. */
export function AvatarStudioDialog({
  value,
  identity,
  status,
  avatarSet = "organic",
  onChange,
  open,
  onOpenChange,
  saving = false,
  error,
}: AvatarStudioProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  saving?: boolean;
  error?: string | null;
}) {
  const [activeTab, setActiveTab] = useState<"bot" | "upload">("bot");
  const [dragOver, setDragOver] = useState(false);
  const [upload, setUpload] = useState<"idle" | "working" | "tooLarge">("idle");
  const fileInputRef = useRef<HTMLInputElement>(null);

  function restoreDefaultAvatar() {
    const next = defaultBotAvatarValue(value);
    if (next !== value) onChange(next);
  }

  async function processImageFile(file: File) {
    if (!file.type.startsWith("image/") || upload === "working") return;
    setUpload("working");
    // Image encoding is loaded on first upload to keep it out of the startup bundle.
    const { encodeBotAvatarFile } = await import("./bot-avatar-image");
    const next = await encodeBotAvatarFile(file).catch(() => null);
    setUpload(next ? "idle" : "tooLarge");
    if (!next) return;
    onChange(next);
    onOpenChange(false);
  }

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void processImageFile(file);
  }

  function handlePaste(event: ClipboardEvent<HTMLButtonElement>) {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!item?.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) {
        void processImageFile(file);
        break;
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="w-[360px] max-w-full gap-4 rounded-3xl p-5 sm:max-w-[360px]"
        data-testid="avatar-studio"
      >
        <DialogHeader className="flex-row items-center justify-between space-y-0">
          <DialogTitle className="text-body font-semibold tracking-tight">
            <Trans>Avatar Studio</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>Choose a bot shape, color, or upload an image</Trans>
          </DialogDescription>
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded-full text-muted-foreground"
            aria-label={t`Close`}
          >
            <X size={16} />
          </Button>
        </DialogHeader>

        <div className="flex flex-col items-center justify-center py-2">
          <BotAvatar
            color={value}
            identity={identity}
            size={78}
            status={status}
            avatarSet={avatarSet}
          />
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(next) => setActiveTab(next as "bot" | "upload")}
          className="gap-4"
        >
          <div className="flex items-center justify-between border-b border-border pb-1">
            <TabsList className="rounded-full">
              <TabsTrigger value="bot" className="rounded-full px-3 text-label">
                <Trans>Bot</Trans>
              </TabsTrigger>
              <TabsTrigger value="upload" className="rounded-full px-3 text-label">
                <Trans>Upload</Trans>
              </TabsTrigger>
            </TabsList>

            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={restoreDefaultAvatar}
              className="text-label text-muted-foreground"
            >
              <Trans>Reset</Trans>
            </Button>
          </div>

          <TabsContent value="bot" className="pt-1" data-testid="avatar-studio-bot-tab">
            <BotLookPicker
              value={value}
              identity={identity}
              avatarSet={avatarSet}
              onChange={(next) => onChange(next)}
              onAvatarSetChange={(set, next) => onChange(next, set)}
            />
          </TabsContent>
          <TabsContent value="upload">
            <button
              type="button"
              aria-label={t`Image upload area`}
              aria-busy={upload === "working"}
              onDragOver={(event) => {
                event.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
              onPaste={handlePaste}
              onClick={() => fileInputRef.current?.click()}
              className={`flex w-full flex-col items-center justify-center rounded-xl border border-dashed p-6 text-center transition-colors ${
                dragOver
                  ? "border-primary bg-primary/10"
                  : "border-border bg-muted hover:border-foreground/30"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void processImageFile(file);
                }}
              />
              <div className="mb-2 grid size-10 place-items-center rounded-full bg-secondary text-muted-foreground">
                {upload === "working" ? (
                  <Loader2 size={18} strokeWidth={1.8} className="animate-spin" />
                ) : (
                  <Upload size={18} strokeWidth={1.8} />
                )}
              </div>
              <p className="text-body-sm font-medium text-muted-foreground">
                <Trans>Drag, drop, or paste an image or GIF</Trans>
              </p>
              <span className="mt-3 rounded-lg bg-secondary px-3 py-1.5 text-label font-medium text-foreground">
                <Trans>Choose file</Trans>
              </span>
            </button>
            {upload === "tooLarge" ? (
              <p role="alert" className="mt-2 text-label text-destructive">
                <Trans>That image is too large. Try a shorter or smaller GIF.</Trans>
              </p>
            ) : null}
          </TabsContent>
        </Tabs>

        {error ? (
          <p role="alert" className="text-label text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter className="border-border sm:justify-end">
          <Button
            variant="secondary"
            size="sm"
            type="button"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            <Trans>Done</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
