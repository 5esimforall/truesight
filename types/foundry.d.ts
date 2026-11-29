/**
 * Minimal Foundry configuration augmentations for Truesight.
 * Core Foundry globals and types are provided by `fvtt-types`.
 */

import type {
  CatalogRevisions,
  CatalogStatusState,
  PersistedReviewStateV2,
  ReviewState,
  TruesightApi,
} from "./api-v1.d.ts";

export type TruesightChangedPayload = {
  readonly changes: readonly import('./api-v1.d.ts').ChangeDomain[];
  reason?: string;
  status?: CatalogStatusState;
  revisions?: CatalogRevisions;
};

export interface QuickInsertSearchItem {
  uuid?: string;
  name?: string;
  documentType?: string;
  subType?: string;
  package?: string;
  packageName?: string;
  source?: string;
  img?: string | null;
  originalName?: string;
  __source?: string;
  dragData?: Record<string, unknown>;
  _stats?: { compendiumSource?: string | null; [key: string]: unknown };
  flags?: Record<string, unknown>;
  system?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface QuickInsertSearchResult {
  item: QuickInsertSearchItem;
  [key: string]: unknown;
}

export interface QuickInsertGlobal {
  hasIndex?: boolean;
  searchLib?: { index?: unknown };
  search?: (
    query: string,
    filter?: (result: QuickInsertSearchResult) => boolean,
    maxResults?: number,
  ) => QuickInsertSearchResult[];
  forceIndex?: () => Promise<void>;
}

export interface ParserGlobal {
  SOURCE_JSON_TO_FULL?: Record<string, string>;
  SOURCE_JSON_TO_ABV?: Record<string, string>;
  SOURCE_JSON_TO_DATE?: Record<string, string>;
}

export interface PlutoniumEntity {
  ENG_name?: unknown;
  name?: unknown;
  source?: unknown;
  level?: unknown;
  className?: unknown;
  classSource?: unknown;
  subclassShortName?: unknown;
  subclassSource?: unknown;
  shortName?: unknown;
  edition?: string;
  prerequisite?: unknown;
  prerequisites?: unknown;
  entries?: unknown;
  page?: number | string | null;
  [key: string]: unknown;
}

export interface PlutoniumUnpackedUid {
  name?: unknown;
  source?: unknown;
  level?: unknown;
  className?: unknown;
  classSource?: unknown;
  subclassShortName?: unknown;
  subclassSource?: unknown;
  [key: string]: unknown;
}

export interface PlutoniumDataLoader {
  pCacheAndGet?: (
    page: string,
    source: string,
    hash: string,
    options?: { isCopy?: boolean },
  ) => Promise<PlutoniumEntity | null | undefined>;
}

export interface PlutoniumDataUtil {
  proxy?: {
    unpackUid?: (tag: string, uid: string) => PlutoniumUnpackedUid;
  };
}

export interface PlutoniumUrlUtil {
  URL_TO_HASH_BUILDER?: {
    "classes.html"?: (data: { name: unknown; source: unknown }) => string;
    subclass?: (data: {
      name: unknown;
      shortName: unknown;
      source: unknown;
      className: unknown;
      classSource: unknown;
    }) => string;
    [key: string]: ((data: Record<string, unknown>) => string) | undefined;
  };
}

export type PersistedReviewSetting =
  | { [K in keyof ReviewState]: ReviewState[K] }
  | { [K in keyof PersistedReviewStateV2]: PersistedReviewStateV2[K] }
  | null;

declare module "fvtt-types/configuration" {
  interface ModuleConfig {
    truesight: {
      api?: TruesightApi;
    };
    "quick-insert": Record<string, never>;
    "plutonium-cn": Record<string, never>;
    "dnd-simplified-chinese-babele-patch": Record<string, never>;
  }

  interface SettingConfig {
    "truesight.review": PersistedReviewSetting;
    "quick-insert.embeddedIndexing": boolean;
    "quick-insert.gmOnly": boolean;
  }

  namespace Hooks {
    interface HookConfig {
      truesightChanged: (change: TruesightChangedPayload) => void;
      "QuickInsert:IndexCompleted": () => void;
      "babele.ready": () => void;
      "babele.dataLoaded": () => void;
      "babele.reinitialized": () => void;
      "srd5e.configUpdate": () => void;
      createCompendium: (pack: foundry.documents.collections.CompendiumCollection.Any, ...args: unknown[]) => void;
      deleteCompendium: (pack: foundry.documents.collections.CompendiumCollection.Any, ...args: unknown[]) => void;
    }
  }
}

declare global {
  interface CONFIG {
    DND5E?: {
      sourceBooks?: Record<string, string>;
    };
  }

  var QuickInsert: QuickInsertGlobal | undefined;
  var Parser: ParserGlobal | undefined;
  var DataLoader: PlutoniumDataLoader | undefined;
  var DataUtil: PlutoniumDataUtil | undefined;
  var UrlUtil: PlutoniumUrlUtil | undefined;
}
