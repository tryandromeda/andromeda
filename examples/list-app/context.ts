import type { Context as FrameworkContext } from "persei/context.ts";
import type { Session } from "persei/session.ts";
import type { User } from "./db.ts";

export type IslandsMap = Record<string, (props: Record<string, unknown>) => unknown>;

export interface ListState {
  db: DatabaseSync;
  islands: IslandsMap;
  session: Session;
  user: User | null;
  unreadCount: number;
}

export type Context = FrameworkContext<ListState>;
