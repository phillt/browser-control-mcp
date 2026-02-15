export interface ServerMessageBase {
  cmd: string;
}

export interface OpenTabServerMessage extends ServerMessageBase {
  cmd: "open-tab";
  url: string;
}

export interface CloseTabsServerMessage extends ServerMessageBase {
  cmd: "close-tabs";
  tabIds: number[];
}

export interface GetTabListServerMessage extends ServerMessageBase {
  cmd: "get-tab-list";
}

export interface GetBrowserRecentHistoryServerMessage extends ServerMessageBase {
  cmd: "get-browser-recent-history";
  searchQuery?: string;
}

export interface GetTabContentServerMessage extends ServerMessageBase {
  cmd: "get-tab-content";
  tabId: number;
  offset?: number;
}

export interface ReorderTabsServerMessage extends ServerMessageBase {
  cmd: "reorder-tabs";
  tabOrder: number[];
}

export interface FindHighlightServerMessage extends ServerMessageBase {
  cmd: "find-highlight";
  tabId: number;
  queryPhrase: string;
}

export interface GroupTabsServerMessage extends ServerMessageBase {
  cmd: "group-tabs";
  tabIds: number[];
  isCollapsed: boolean;
  groupColor: string;
  groupTitle: string;
}

export interface GetAccessibilitySnapshotServerMessage extends ServerMessageBase {
  cmd: "get-accessibility-snapshot";
  tabId: number;
  chunkNumber: number;
  ref?: number;
}

export interface GetAccessibilityOverviewServerMessage extends ServerMessageBase {
  cmd: "get-accessibility-overview";
  tabId: number;
}

export interface GetAccessibilitySectionServerMessage extends ServerMessageBase {
  cmd: "get-accessibility-section";
  tabId: number;
  ref: number;
  chunkNumber: number;
}

export interface ClickPageElementServerMessage extends ServerMessageBase {
  cmd: "click-page-element";
  tabId: number;
  ref: number;
}

export interface TypeIntoPageElementServerMessage extends ServerMessageBase {
  cmd: "type-into-page-element";
  tabId: number;
  ref: number;
  text: string;
}

export interface SelectPageOptionServerMessage extends ServerMessageBase {
  cmd: "select-page-option";
  tabId: number;
  ref: number;
  value: string;
}

export interface ClearPageInputServerMessage extends ServerMessageBase {
  cmd: "clear-page-input";
  tabId: number;
  ref: number;
}

export interface PressPageKeyServerMessage extends ServerMessageBase {
  cmd: "press-page-key";
  tabId: number;
  ref: number;
  key: string;
}

export type ServerMessage =
  | OpenTabServerMessage
  | CloseTabsServerMessage
  | GetTabListServerMessage
  | GetBrowserRecentHistoryServerMessage
  | GetTabContentServerMessage
  | ReorderTabsServerMessage
  | FindHighlightServerMessage
  | GroupTabsServerMessage
  | GetAccessibilitySnapshotServerMessage
  | GetAccessibilityOverviewServerMessage
  | GetAccessibilitySectionServerMessage
  | ClickPageElementServerMessage
  | TypeIntoPageElementServerMessage
  | SelectPageOptionServerMessage
  | ClearPageInputServerMessage
  | PressPageKeyServerMessage;

export type ServerMessageRequest = ServerMessage & { correlationId: string };
