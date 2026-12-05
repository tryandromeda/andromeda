// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.


import {
  ArrowDownUp,
  ArrowUp,
  Bell,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Download,
  ExternalLink,
  Flame,
  GitFork,
  GitPullRequest,
  Globe,
  GripVertical,
  Heart,
  List,
  ListChecks,
  Lock,
  LogIn,
  LogOut,
  MessageCircle,
  Package,
  Pencil,
  Plus,
  Search,
  Settings,
  Square,
  SquarePen,
  Star,
  Tag,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  XCircle,
} from "https://esm.sh/lucide-preact@0.460.0?deps=preact@10.29.8";
import { h, renderToString, type VNode } from "persei/jsx.ts";

// deno-lint-ignore no-explicit-any
type LucideComponent = (props: Record<string, any>) => unknown;

interface IconSpec {
  component: LucideComponent;
  filled?: boolean;
}

const ICONS: Record<string, IconSpec> = {
  "list-bullets": { component: List },
  "magnifying-glass": { component: Search },
  plus: { component: Plus },
  heart: { component: Heart },
  "heart-fill": { component: Heart, filled: true },
  "chat-circle": { component: MessageCircle },
  "git-fork": { component: GitFork },
  star: { component: Star },
  "arrow-up": { component: ArrowUp },
  "dots-six-vertical": { component: GripVertical },
  trash: { component: Trash2 },
  "git-pull-request": { component: GitPullRequest },
  "caret-down": { component: ChevronDown },
  "caret-right": { component: ChevronRight },
  "sign-in": { component: LogIn },
  "sign-out": { component: LogOut },
  "arrow-square-out": { component: ExternalLink },
  "check-circle": { component: CheckCircle2 },
  "x-circle": { component: XCircle },
  "circle-dashed": { component: CircleDashed },
  "pencil-simple": { component: Pencil },
  "arrows-down-up": { component: ArrowDownUp },
  "note-pencil": { component: SquarePen },
  package: { component: Package },
  "download-simple": { component: Download },
  gear: { component: Settings },
  bell: { component: Bell },
  tag: { component: Tag },
  "users-three": { component: Users },
  lock: { component: Lock },
  globe: { component: Globe },
  fire: { component: Flame },
  "trend-up": { component: TrendingUp },
  "list-checks": { component: ListChecks },
  "check-square": { component: CheckSquare },
  square: { component: Square },
  "upload-simple": { component: Upload },
  check: { component: Check },
};

export type IconName = keyof typeof ICONS;

function iconVNode(name: IconName): VNode | null {
  const spec = ICONS[name];
  if (!spec) return null;
  const props: Record<string, unknown> = {
    size: "1em",
    strokeWidth: 2,
    "aria-hidden": "true",
  };
  if (spec.filled) {
    props.fill = "currentColor";
  }
  return h(spec.component as unknown as string, props);
}

/** Raw `<svg>` markup for `name`, rendered by lucide-preact. */
export function iconHtml(name: IconName): string {
  const vnode = iconVNode(name);
  return vnode ? renderToString(vnode) : "";
}

/** An icon as a Preact vnode, sized to the surrounding font-size. */
export function Icon({ name, className }: { name: IconName; className?: string }): VNode {
  return h("span", {
    className: className ? `icon ${className}` : "icon",
    children: iconVNode(name),
  });
}
