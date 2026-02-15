export interface ExtensionMessageBase {
  resource: string;
  correlationId: string;
}

export interface TabContentExtensionMessage extends ExtensionMessageBase {
  resource: "tab-content";
  tabId: number;
  fullText: string;
  isTruncated: boolean;
  totalLength: number;
  links: { url: string; text: string }[];
}

export interface BrowserTab {
  id?: number;
  url?: string;
  title?: string;
  lastAccessed?: number;
}

export interface TabsExtensionMessage extends ExtensionMessageBase {
  resource: "tabs";
  tabs: BrowserTab[];
}

export interface OpenedTabIdExtensionMessage extends ExtensionMessageBase {
  resource: "opened-tab-id";
  tabId: number | undefined;
}

export interface BrowserHistoryItem {
  url?: string;
  title?: string;
  lastVisitTime?: number;
}

export interface BrowserHistoryExtensionMessage extends ExtensionMessageBase {
  resource: "history";

  historyItems: BrowserHistoryItem[];
}

export interface ReorderedTabsExtensionMessage extends ExtensionMessageBase {
  resource: "tabs-reordered";
  tabOrder: number[];
}

export interface FindHighlightExtensionMessage extends ExtensionMessageBase {
  resource: "find-highlight-result";
  noOfResults: number;
}

export interface TabsClosedExtensionMessage extends ExtensionMessageBase {
  resource: "tabs-closed";
}

export interface TabGroupCreatedExtensionMessage extends ExtensionMessageBase {
  resource: "new-tab-group";
  groupId: number;
}

export interface AccessibilitySnapshotExtensionMessage extends ExtensionMessageBase {
  resource: "accessibility-snapshot";
  tabId: number;
  snapshot: string;
  chunkNumber: number;
  totalChunks: number;
  totalLength: number;
}

export interface AccessibilityOverviewExtensionMessage extends ExtensionMessageBase {
  resource: "accessibility-overview";
  tabId: number;
  overview: string;
}

export interface AccessibilitySectionExtensionMessage extends ExtensionMessageBase {
  resource: "accessibility-section";
  tabId: number;
  snapshot: string;
  chunkNumber: number;
  totalChunks: number;
  totalLength: number;
}

export interface ElementInteractionExtensionMessage extends ExtensionMessageBase {
  resource: "element-interaction-result";
  success: boolean;
  description: string;
}

export type ExtensionMessage =
  | TabContentExtensionMessage
  | TabsExtensionMessage
  | OpenedTabIdExtensionMessage
  | BrowserHistoryExtensionMessage
  | ReorderedTabsExtensionMessage
  | FindHighlightExtensionMessage
  | TabsClosedExtensionMessage
  | TabGroupCreatedExtensionMessage
  | AccessibilitySnapshotExtensionMessage
  | AccessibilityOverviewExtensionMessage
  | AccessibilitySectionExtensionMessage
  | ElementInteractionExtensionMessage;

export interface ExtensionError {
  correlationId: string;
  errorMessage: string;
}