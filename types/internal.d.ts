import type {
  CatalogMemberStatus,
  IdentifiedSource,
  LookupCollection,
  PreparedSourceEnvironment,
  ReviewReason,
  RulesEdition,
  SourceEnvironment,
  SourceItemInput,
  SourcePackLike,
} from './api-v1.d.ts';

export interface CatalogSearchItem extends SourceItemInput {
  name?: string;
  documentType: string;
  subType?: string;
  img?: string | null;
  originalName?: string;
  _stats?: { compendiumSource?: string | null; [key: string]: unknown } | null;
  flags?: {
    babele?: { originalName?: string; [key: string]: unknown };
    neptunium?: { englishName?: string | null; [key: string]: unknown };
    'chris-premades'?: { info?: { identifier?: string; [key: string]: unknown }; [key: string]: unknown };
    'gambits-premades'?: { gpsUuid?: string; [key: string]: unknown };
    [key: string]: unknown;
  } | null;
  system: Record<string, any> | null | undefined;
}

export interface CatalogSearchResult {
  item: CatalogSearchItem;
  [key: string]: unknown;
}

export interface CatalogIndexPack extends SourcePackLike {
  visible?: boolean;
  documentName?: string;
  index?: { get(key: string): Record<string, any> | undefined; values(): IterableIterator<Record<string, any>> } | null;
  getDocument?(id: string): Promise<any>;
}

export interface CatalogPreparedEnvironment extends PreparedSourceEnvironment {
  packs?: LookupCollection<CatalogIndexPack> | null;
  collections?: { get(type: string): { get(id: string): any } | undefined } | null;
  items?: { get(id: string): any } | null;
  actors?: { get(id: string): any } | null;
  externalIdentities?: Map<string, ExternalIdentityRecord>;
  system?: (SourceEnvironment['system'] & { id?: string; documentTypes?: Record<string, Record<string, unknown> | string[] | undefined> }) | null;
}

export interface CatalogInputEnvironment extends SourceEnvironment {
  packs?: LookupCollection<CatalogIndexPack> | null;
  collections?: { get(type: string): { get(id: string): any } | undefined } | null;
  items?: { get(id: string): any } | null;
  actors?: { get(id: string): any } | null;
  externalIdentities?: Map<string, ExternalIdentityRecord>;
  system?: (SourceEnvironment['system'] & { id?: string; documentTypes?: Record<string, Record<string, unknown> | string[] | undefined> }) | null;
}

export interface ExternalIdentityRecord {
  status: string;
  warning?: ReviewReason | null;
  identifier?: string;
  originalName?: string | null;
  type?: string;
  rules?: RulesEdition;
  page?: number | string | null;
  context?: Record<string, unknown>;
  trace?: unknown;
  ruleEntries?: unknown;
}

export interface OwnerIdentity {
  key: string;
  kind: string;
  id: string;
  rules: RulesEdition;
  classIdentifier: string | null;
  level?: number | null;
}

export interface OwnerRegistry {
  aliases: Map<string, OwnerIdentity[]>;
  grants: Map<string, OwnerIdentity[]>;
  identifiers: Map<string, OwnerIdentity[]>;
  byKey: Map<string, { type: string; identifier: string; classIdentifier: string | null }>;
}

export interface NameEvidenceItem {
  key: string;
  value: string;
  source: 'display' | 'original' | 'bilingual';
}

export interface DescribedEntry {
  result: CatalogSearchResult;
  uuid: string;
  spell: boolean;
  id: string | null;
  rules: RulesEdition | null;
  level: unknown;
  school: unknown;
  warning: ReviewReason | null;
  fingerprint: string;
  nameFingerprint: string | null;
  subType: string | undefined;
  img: string | null;
  contextJson: string;
  type: string;
  system: Record<string, any>;
  source: IdentifiedSource;
  externalContext: Record<string, unknown> | undefined;
  trace: unknown;
  nameEvidence: NameEvidenceItem[] | null;
  _indexed: Record<string, any>;
  _originalName: string;
  englishKey: string;
  _suppliedName: boolean;
  documentType: string;
  sourceConflict: boolean;
  origin: string;
  base: string;
  suffixBook: string | null;
  names: string[];
  tags: string[];
  srd: boolean;
  key: string | null;
  risk: 'implementation' | null;
  kind: string | null;
  context: Record<string, any> | null;
  reason: ReviewReason | string | null;
  groupReason: 'identifier' | 'origin';
  status?: Exclude<CatalogMemberStatus, 'not-indexed'>;
  effectiveReason?: string | null;
}
