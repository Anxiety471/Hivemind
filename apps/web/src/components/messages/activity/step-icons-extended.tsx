import type { StepCategory } from "@rakazo/chat-ui/tool-category";
import {
  Binary,
  Bot,
  Brain,
  CalendarClock,
  CalendarDays,
  Database,
  HardDrive,
  Image,
  Plug,
  ShieldCheck,
  Ticket,
  Workflow,
} from "lucide-react";

/** The icon of a less common category; loaded on first use by `StepCategoryIcon`. */
export function ExtendedStepIcon({
  category,
  className,
}: {
  category: StepCategory;
  className: string;
}) {
  switch (category) {
    case "code":
      return <Binary className={className} aria-hidden="true" />;
    case "ticket":
      return <Ticket className={className} aria-hidden="true" />;
    case "schedule":
      return <CalendarClock className={className} aria-hidden="true" />;
    case "calendar":
      return <CalendarDays className={className} aria-hidden="true" />;
    case "memory":
      return <Brain className={className} aria-hidden="true" />;
    case "bot":
      return <Bot className={className} aria-hidden="true" />;
    case "drive":
      return <HardDrive className={className} aria-hidden="true" />;
    case "approval":
      return <ShieldCheck className={className} aria-hidden="true" />;
    case "database":
      return <Database className={className} aria-hidden="true" />;
    case "media":
      return <Image className={className} aria-hidden="true" />;
    case "agent":
      return <Workflow className={className} aria-hidden="true" />;
    case "integration":
      return <Plug className={className} aria-hidden="true" />;
    default:
      return null;
  }
}
