import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AuditBusinessObject {
  id: string;
  displayName: string;
  isSupported?: boolean;
  status?: 'SUPPORTED' | 'UNSUPPORTED';
  restProduct?: string;
  restBusinessObjectType?: string;
  restValue?: string;
  payloadTemplate?: any;
  payloadOverrides?: Record<string, string>;
  aliases?: string[];
}

export interface AuditProduct {
  sno?: number;
  id: string;
  displayName: string;
  productName: string;
  shortCodes: string[];
  aliases: string[];
  instanceProductName?: string;
  restProduct: string | null;
  productId?: string | null;
  defaultPayloadTemplate?: any;
  mappingStatus: 'CONFIRMED' | 'UNRESOLVED';
  requiresBusinessObjectType: boolean;
  businessObjects: AuditBusinessObject[];
}

export interface PublicAuditBusinessObject {
  id: string;
  displayName: string;
  isSupported: boolean;
  status: 'SUPPORTED' | 'UNSUPPORTED';
}

export interface PublicAuditProduct {
  sno?: number;
  id: string;
  displayName: string;
  productName: string;
  shortCodes: string[];
  mappingStatus: 'CONFIRMED' | 'UNRESOLVED';
  requiresBusinessObjectType: boolean;
  businessObjects: PublicAuditBusinessObject[];
}

export interface ProductResolutionResult {
  matched: boolean;
  product?: AuditProduct;
  businessObject?: AuditBusinessObject | null;
  status: 'CONFIRMED' | 'UNRESOLVED' | 'NOT_CONFIGURED' | 'NOT_FOUND';
  message?: string;
}

function getCatalogPath(): string {
  const candidates = [
    path.resolve(__dirname, '../config/auditProductCatalog.json'),
    path.resolve(__dirname, '../../src/config/auditProductCatalog.json'),
    path.resolve(process.cwd(), 'src/config/auditProductCatalog.json'),
    path.resolve(process.cwd(), 'backend/src/config/auditProductCatalog.json'),
    path.resolve(process.cwd(), 'dist/config/auditProductCatalog.json')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

export class AuditProductCatalogService {
  private products: AuditProduct[] = [];

  constructor() {
    this.loadCatalog();
  }

  public loadCatalog(): void {
    const catalogPath = getCatalogPath();
    try {
      if (fs.existsSync(catalogPath)) {
        const raw = fs.readFileSync(catalogPath, 'utf-8');
        const parsed: AuditProduct[] = JSON.parse(raw);
        this.products = parsed.map((product) => this.hydrateProduct(product));
      } else {
        console.warn(`[Audit Product Catalog] Config file not found at ${catalogPath}`);
        this.products = [];
      }
    } catch (err: any) {
      console.error('[Audit Product Catalog] Failed to load catalog:', err.message);
      this.products = [];
    }
  }

  /**
   * Hydrates compact catalog entries so every supported business object has a complete
   * `payloadTemplate` and `restProduct` at runtime, while keeping the JSON easy to edit.
   */
  private hydrateProduct(product: AuditProduct): AuditProduct {
    const baseRestProduct = (product.restProduct || product.instanceProductName || '').trim() || null;
    const isZeroBo = !product.requiresBusinessObjectType;
    const defaultFlags = isZeroBo
      ? {
          eventType: 'ALL',
          timeZone: 'UTC',
          includeChildObjects: 'false',
          includeImpersonator: 'false',
          includeAttributes: 'false',
          attributeDetailMode: 'false',
          includeExtendedObjectIdentiferColumns: 'false',
        }
      : {
          eventType: 'ALL',
          timeZone: 'UTC',
          includeChildObjects: 'true',
          includeImpersonator: 'false',
          includeAttributes: 'true',
          attributeDetailMode: 'true',
          includeExtendedObjectIdentiferColumns: 'true',
        };

    const hydratedBos = (product.businessObjects || []).map((bo) => {
      const effectiveRestProduct = (bo.restProduct || bo.payloadTemplate?.product || baseRestProduct || '').trim() || undefined;
      const effectiveVo = (bo.restBusinessObjectType || bo.restValue || bo.payloadTemplate?.businessObjectType || '').trim() || undefined;
      const mergedTemplate = {
        ...defaultFlags,
        ...(product.defaultPayloadTemplate || {}),
        ...(bo.payloadTemplate || {}),
        ...(bo.payloadOverrides || {}),
        ...(effectiveRestProduct ? { product: effectiveRestProduct } : {}),
        ...(effectiveVo !== undefined ? { businessObjectType: effectiveVo } : {}),
        ...(product.productId && !bo.payloadTemplate?.productId ? { productId: product.productId } : {}),
      };
      return {
        ...bo,
        restProduct: effectiveRestProduct,
        restBusinessObjectType: effectiveVo,
        restValue: bo.restValue || effectiveVo,
        payloadTemplate: bo.isSupported === false ? bo.payloadTemplate : mergedTemplate,
      };
    });

    return {
      ...product,
      restProduct: baseRestProduct,
      businessObjects: hydratedBos,
    };
  }

  public getAllProducts(): AuditProduct[] {
    return this.products;
  }

  /**
   * Returns safe public catalog for frontend UI without exposing raw credentials or internal secrets.
   * Includes isSupported and status so the UI knows which business objects have tested payloads.
   */
  public getPublicCatalog(): PublicAuditProduct[] {
    return this.products.map(p => {
      const cleanDisplayName = (p.displayName || '').replace(/\s*\([^)]*\)$/, '').trim();
      const cleanProductName = (p.productName || cleanDisplayName).replace(/\s*\([^)]*\)$/, '').trim();
      return {
        sno: p.sno,
        id: p.id,
        displayName: cleanDisplayName,
        productName: cleanProductName,
        shortCodes: p.shortCodes,
        mappingStatus: 'CONFIRMED',
        requiresBusinessObjectType: p.requiresBusinessObjectType,
        businessObjects: (p.businessObjects || []).map(bo => ({
          id: bo.id,
          displayName: bo.displayName,
          isSupported: bo.isSupported !== false,
          status: bo.isSupported === false ? 'UNSUPPORTED' : 'SUPPORTED'
        }))
      };
    });
  }

  /**
   * Resolves a raw product identifier, display name, shortcode, or natural language query to a catalog product.
   */
  public resolveProduct(query?: string): AuditProduct | null {
    if (!query) return null;
    const clean = query.trim().toLowerCase();
    if ([
      'business object', 'business objects', 'business object type', 'object',
      'all', 'all business objects', 'any', 'none', 'unknown', 'unspecified', 'n/a',
    ].includes(clean)) {
      return null;
    }

    // Priority 0: Explicit check for HCM / Global Human Resources (ensuring separation from HCM Common Architecture)
    if (!clean.includes('common architecture')) {
      if (
        clean === 'hcm' ||
        clean.includes('global human resources') ||
        clean.includes('human resources') ||
        clean.includes('global resources') ||
        clean.includes('global resouces') ||
        clean.includes('per / hcm')
      ) {
        const hcmProd = this.products.find(p => p.id === 'hcm' || p.sno === 32);
        if (hcmProd) return hcmProd;
      }
    }

    // Priority 0.1: Check for HCM Common Architecture
    if (clean.includes('common architecture') || clean === 'hca') {
      const hcaProd = this.products.find(p => p.sno === 36 || p.id === 'hcm_common_architecture');
      if (hcaProd) return hcaProd;
    }

    // Priority 0.2: Check for OPSS
    if (clean === 'opss' || clean.includes('platform security')) {
      const opssProd = this.products.find(p => p.id === 'opss' || p.sno === 3);
      if (opssProd) return opssProd;
    }

    // 1. Direct ID match
    const byId = this.products.find(p => p.id.toLowerCase() === clean);
    if (byId) return byId;

    // 2. Direct restProduct match
    const byRest = this.products.find(p => p.restProduct && p.restProduct.toLowerCase() === clean);
    if (byRest) return byRest;

    // 3. Exact shortcode match
    const byShortCode = this.products.find(p => 
      p.shortCodes.some(sc => sc.toLowerCase() === clean)
    );
    if (byShortCode) return byShortCode;

    // 4. Exact productName match
    const byProductName = this.products.find(p => p.productName && p.productName.toLowerCase() === clean);
    if (byProductName) return byProductName;

    // 5. Exact display name match
    const byDisplay = this.products.find(p => p.displayName.toLowerCase() === clean);
    if (byDisplay) return byDisplay;

    // 6. Exact alias match
    const byAlias = this.products.find(p => 
      (p.aliases || []).some(a => a.toLowerCase() === clean)
    );
    if (byAlias) return byAlias;

    // 7. Substring / Token matching
    const tokenMatches = this.products.filter(p => {
      const pName = p.displayName.toLowerCase();
      const rawName = (p.productName || '').toLowerCase();
      if (clean.includes(pName) || pName.includes(clean)) return true;
      if (rawName && (clean.includes(rawName) || rawName.includes(clean))) return true;
      return (p.aliases || []).some(a => {
        const aLower = a.toLowerCase();
        if (aLower.length <= 5) {
          const escaped = aLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp(`\\b${escaped}\\b`).test(clean) || aLower === clean;
        }
        return clean.includes(aLower) || aLower.includes(clean);
      });
    });

    if (tokenMatches.length === 1) {
      return tokenMatches[0];
    }

    if (tokenMatches.length > 1) {
      // Prefer longest product name first (e.g. "Sales Catalog" over "Sales")
      const sorted = [...tokenMatches].sort((a, b) => (b.displayName || '').length - (a.displayName || '').length);
      const wordMatch = sorted.find(p => {
        const rawName = (p.productName || '').toLowerCase();
        return new RegExp(`\\b${rawName}\\b`, 'i').test(clean) ||
               p.shortCodes.some(sc => new RegExp(`\\b${sc.toLowerCase()}\\b`, 'i').test(clean));
      });
      if (wordMatch) return wordMatch;
      return sorted[0];
    }

    return null;
  }

  /**
   * Resolves business object within a product.
   */
  public resolveBusinessObject(product: AuditProduct, query?: string): AuditBusinessObject | null {
    if (!product.requiresBusinessObjectType || !product.businessObjects || product.businessObjects.length === 0) {
      return null;
    }

    if (!query || !query.trim()) {
      return null;
    }

    const clean = query.trim().toLowerCase();
    if ([
      'business object', 'business objects', 'business object type', 'object',
      'all', 'all business objects', 'any', 'none', 'unknown', 'unspecified', 'n/a',
    ].includes(clean)) {
      return null;
    }

    // 1. Match by ID, restBusinessObjectType, or restValue
    const byId = product.businessObjects.find(bo => 
      bo.id.toLowerCase() === clean || 
      (bo.restBusinessObjectType && bo.restBusinessObjectType.toLowerCase() === clean) ||
      (bo.restValue && bo.restValue.toLowerCase() === clean)
    );
    if (byId) return byId;

    // 2. Match by display name
    const byDisplay = product.businessObjects.find(bo => 
      bo.displayName.toLowerCase() === clean
    );
    if (byDisplay) return byDisplay;

    // 3. Match by aliases
    const byAlias = product.businessObjects.find(bo => 
      bo.aliases?.some(a => a.toLowerCase() === clean || clean.includes(a.toLowerCase()))
    );
    if (byAlias) return byAlias;

    // 4. Substring match
    const subMatch = product.businessObjects.find(bo => 
      clean.includes(bo.displayName.toLowerCase()) || 
      bo.displayName.toLowerCase().includes(clean)
    );
    if (subMatch) return subMatch;

    return null;
  }

  /**
   * Full end-to-end resolution of product & business object from parameters.
   * Enforces that unsupported business objects return a clean NOT_CONFIGURED status.
   */
  /**
   * Resolves a Product from words adjacent to the label "product" / "prodcut"
   * (e.g. "for benefits product", "of product expenses", "product \"Common CRM\"").
   * Uses Exact-First matching (5 -> 1 words) so multi-word names like "Common CRM" beat
   * partial words like "Common", without swallowing extra trailing words.
   */
  public resolveProductAdjacentToLabel(message: string): { product: AuditProduct; strippedMessage: string } | null {
    if (!message) return null;
    const clean = message.toLowerCase();
    const stopPre = new Set(['for', 'of', 'in', 'on', 'the', 'a', 'an', 'is', 'with', 'from', 'to', 'only', 'audit', 'records', 'activities']);
    const patterns: RegExp[] = [
      // "<words> product"
      /\b([a-z0-9\s"']{2,60}?)\s+(?:product|prodcut)\b/gi,
      // "product <words>"
      /\b(?:product|prodcut)\s+(?:is\s+|:\s*)?([a-z0-9\s"']{2,60})/gi,
    ];

    const findExactProduct = (cand: string): AuditProduct | null => {
      const c = cand.toLowerCase().trim();
      if (!c) return null;
      return this.products.find(p =>
        p.id.toLowerCase() === c ||
        (p.productName || '').toLowerCase() === c ||
        p.displayName.toLowerCase() === c ||
        p.shortCodes.some(sc => sc.toLowerCase() === c) ||
        (p.aliases || []).some(a => a.toLowerCase() === c)
      ) || null;
    };

    const buildStripped = (isSuffix: boolean, rawSlice: string): string => {
      const esc = rawSlice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const exactSpan = isSuffix
        ? new RegExp(`["']?${esc}["']?\\s+(?:product|prodcut)\\b`, 'i')
        : new RegExp(`\\b(?:product|prodcut)\\s+(?:is\\s+|:\\s*)?["']?${esc}["']?`, 'i');
      return clean.replace(exactSpan, ' ').replace(/\s+/g, ' ').trim();
    };

    for (const pat of patterns) {
      let m: RegExpExecArray | null;
      while ((m = pat.exec(clean)) !== null) {
        const isSuffix = pat.source.startsWith('\\b([a-z0-9');
        const rawWords = m[1].replace(/["']/g, ' ').trim().split(/\s+/).filter(Boolean);

        // Pass 1: Exact match from longest (5 words) down to shortest (1 word)
        for (let len = Math.min(5, rawWords.length); len >= 1; len--) {
          const slice = isSuffix ? rawWords.slice(rawWords.length - len) : rawWords.slice(0, len);
          while (slice.length > 0 && stopPre.has(slice[0])) slice.shift();
          if (slice.length === 0) continue;
          const candidate = slice.join(' ');
          if (candidate.length < 2) continue;
          const exact = findExactProduct(candidate);
          if (exact) {
            return { product: exact, strippedMessage: buildStripped(isSuffix, candidate) };
          }
        }

        // Pass 2: Fuzzy fallback (e.g. typos like "global resouces") from 2 -> 4 words, then 1
        for (const len of [2, 3, 4, 1].filter(l => l <= rawWords.length)) {
          const slice = isSuffix ? rawWords.slice(rawWords.length - len) : rawWords.slice(0, len);
          while (slice.length > 0 && stopPre.has(slice[0])) slice.shift();
          if (slice.length === 0) continue;
          const candidate = slice.join(' ');
          if (candidate.length < 3) continue;
          const fuzzy = this.resolveProduct(candidate);
          if (fuzzy) {
            return { product: fuzzy, strippedMessage: buildStripped(isSuffix, candidate) };
          }
        }
      }
    }
    return null;
  }

  /**
   * Finds a supported Business Object mentioned in a natural-language message
   * (even when the user omits labels like "product" / "business object type" or uses "prod : bo").
   */
  public resolveBusinessObjectFromMessage(
    message: string,
    preferredProductQuery?: string | null
  ): { product: AuditProduct; businessObject: AuditBusinessObject } | null {
    if (!message) return null;
    // Known user typo, handled elsewhere in the assistant: the message must still reach the
    // real "Accounting Calendar Setup" object.
    const clean = message.toLowerCase().replace(/\bcalander\b/g, 'calendar');
    const preferred = preferredProductQuery ? this.resolveProduct(preferredProductQuery) : null;
    const genericBoWords = new Set(['product', 'object', 'item', 'group', 'event', 'record', 'status', 'name', 'type']);

    // Plain English words that happen to be catalog object names. "business object" and
    // "product" are what the question is about, not the object that was audited.
    const GENERIC_OBJECT_NAMES = new Set([
      'product', 'products', 'business', 'business object', 'business objects',
      'object', 'objects', 'entity', 'entities', 'record', 'records', 'data',
      'change', 'changes', 'audit', 'history', 'type', 'types', 'setup',
    ]);

    const candidates: Array<{ product: AuditProduct; bo: AuditBusinessObject; score: number }> = [];
    for (const p of this.products) {
      if (p.mappingStatus !== 'CONFIRMED') continue;
      for (const bo of p.businessObjects || []) {
        if (bo.isSupported === false || bo.status === 'UNSUPPORTED') continue;
        const boLower = bo.displayName.toLowerCase();
        if ((GENERIC_OBJECT_NAMES.has(boLower) || genericBoWords.has(boLower)) && (!preferred || preferred.id !== p.id) && !clean.includes(`business object ${boLower}`)) {
          continue;
        }
        const escapedBo = boLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Strip the generic label phrase "business object(s) (type)" before matching generic BO names like "Objects"/"Object",
        // so "Which business object in the product Common CRM..." does not falsely match the "Objects" BO.
        const matchTarget = (GENERIC_OBJECT_NAMES.has(boLower) || genericBoWords.has(boLower))
          ? clean.replace(/\bbusiness\s+objects?(?:\s+type)?\b/g, ' ')
          : clean;
        const matchedName = boLower.length >= 4 && new RegExp(`\\b${escapedBo}\\b`).test(matchTarget);
        const matchedAlias = (bo.aliases || []).some((a) => {
          const al = a.toLowerCase();
          if (al.length < 4) return false;
          const esc = al.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp(`\\b${esc}\\b`).test(matchTarget);
        });
        if (!matchedName && !matchedAlias) continue;

        let score = boLower.length;
        if (preferred && preferred.id === p.id) score += 50;
        const pWords = (p.displayName || '').toLowerCase().split(/\s+/).filter((w) => w.length >= 4);
        for (const w of pWords) {
          if (clean.includes(w)) score += 20;
        }
        candidates.push({ product: p, bo, score });
      }
    }

    if (candidates.length === 0) return null;
    // A named product decides: when its own object is mentioned, an object of the same
    // name in another product must not replace it ("payables product" must stay Payables).
    const preferredMatches = preferred ? candidates.filter(c => c.product.id === preferred.id) : [];
    const pool = preferredMatches.length > 0 ? preferredMatches : candidates;
    pool.sort((a, b) => b.score - a.score);
    return { product: pool[0].product, businessObject: pool[0].bo };
  }

  public resolveAuditRequest(productQuery?: string, boQuery?: string): ProductResolutionResult {
    // Default to Global Human Resources (HCM) if product is omitted
    const effectiveProductQuery = (productQuery || 'Global Human Resources').trim();
    const product = this.resolveProduct(effectiveProductQuery);

    if (!product) {
      return {
        matched: false,
        status: 'NOT_FOUND',
        message: `Product "${effectiveProductQuery}" is not recognized in the Oracle Fusion audit catalog.`
      };
    }

    // Preserve existing implementation for OPSS (Sno 3 or id opss)
    if (product.id === 'opss' || product.sno === 3 || product.restProduct === 'OPSS' || !product.requiresBusinessObjectType) {
      return {
        matched: true,
        product,
        businessObject: null,
        status: 'CONFIRMED'
      };
    }

    // Preserve existing implementation for HCM Common Architecture (Sno 36)
    if (product.sno === 36 || product.id === 'hcm_common_architecture') {
      const hcaBO = product.businessObjects[0] || {
        id: 'configure_hcm_data_loader_parameters',
        displayName: 'Configure HCM Data Loader Parameters',
        isSupported: true,
        status: 'SUPPORTED',
        restBusinessObjectType: 'oracle.apps.hcm.common.core.uiModel.view.HcmDataLoaderParamVO',
        payloadTemplate: product.defaultPayloadTemplate
      };
      return {
        matched: true,
        product,
        businessObject: hcaBO,
        status: 'CONFIRMED'
      };
    }

    // For Global Human Resources (Sno 32 / hcm):
    if (product.id === 'hcm' || product.sno === 32) {
      // If boQuery is specified
      if (boQuery && boQuery.trim()) {
        const resolved = this.resolveBusinessObject(product, boQuery);
        if (resolved) {
          if (resolved.isSupported === false) {
            const firstSupported = product.businessObjects.find(b => b.isSupported !== false);
            return {
              matched: true,
              product,
              businessObject: resolved,
              status: 'NOT_CONFIGURED',
              message: `Business Object Type "${resolved.displayName}" is not yet configured for ${product.displayName}. Supported: "${firstSupported?.displayName || 'Document Records'}".`
            };
          }
          return {
            matched: true,
            product,
            businessObject: resolved,
            status: 'CONFIRMED'
          };
        }
      }
      // If no boQuery or matches Person / Document Records default
      const defaultBO = product.businessObjects.find(b => b.isSupported !== false) || product.businessObjects[0];
      return {
        matched: true,
        product,
        businessObject: defaultBO,
        status: 'CONFIRMED'
      };
    }

    // For products requiring business object type
    if (!product.requiresBusinessObjectType || !product.businessObjects || product.businessObjects.length === 0) {
      return {
        matched: true,
        product,
        businessObject: null,
        status: 'CONFIRMED'
      };
    }

    if (!boQuery || !boQuery.trim()) {
      return {
        matched: true,
        product,
        businessObject: null,
        status: 'UNRESOLVED',
        message: 'Oracle Fusion requires a Business Object Type for this audit query.'
      };
    }

    const businessObject = this.resolveBusinessObject(product, boQuery);
    if (!businessObject) {
      return {
        matched: true,
        product,
        businessObject: null,
        status: 'UNRESOLVED',
        message: `Invalid Business Object Type "${boQuery}" for product "${product.displayName}".`
      };
    }

    // If this Business Object Type is an additional instance value that does not have a tested payload yet:
    if (businessObject.isSupported === false) {
      const firstSupported = product.businessObjects.find(b => b.isSupported !== false);
      return {
        matched: true,
        product,
        businessObject,
        status: 'NOT_CONFIGURED',
        message: `Business Object Type "${businessObject.displayName}" is not yet configured for ${product.displayName}.${firstSupported ? ` Supported: "${firstSupported.displayName}".` : ''}`
      };
    }

    return {
      matched: true,
      product,
      businessObject,
      status: 'CONFIRMED'
    };
  }
}

export const auditProductCatalogService = new AuditProductCatalogService();
