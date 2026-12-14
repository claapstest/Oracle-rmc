import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Layers, Search, X } from 'lucide-react';
import type { AuditExportProductSelection } from '../utils/auditHistoryExportStore';

export interface CatalogBusinessObject {
  id: string;
  displayName: string;
  isSupported?: boolean;
  status?: 'SUPPORTED' | 'UNSUPPORTED';
}

export interface CatalogProduct {
  id: string;
  displayName: string;
  productName: string;
  requiresBusinessObjectType: boolean;
  businessObjects: CatalogBusinessObject[];
}

interface AuditScopePickerModalProps {
  isOpen: boolean;
  products: CatalogProduct[];
  initialSelections: AuditExportProductSelection[];
  onClose: () => void;
  onApply: (selections: AuditExportProductSelection[]) => void;
}

export function formatCleanProductName(p: CatalogProduct): string {
  return (p.displayName || p.productName || p.id).replace(/\s*\([^)]*\)$/, '').trim();
}

export function getSupportedBos(p: CatalogProduct): CatalogBusinessObject[] {
  return (p.businessObjects || []).filter(
    (bo) => bo.isSupported !== false && bo.status !== 'UNSUPPORTED'
  );
}

export const AuditScopePickerModal: React.FC<AuditScopePickerModalProps> = ({
  isOpen,
  products,
  initialSelections,
  onClose,
  onApply
}) => {
  const [draftMap, setDraftMap] = useState<Record<string, AuditExportProductSelection>>({});
  const [focusedProductId, setFocusedProductId] = useState<string>('');
  const [productSearch, setProductSearch] = useState<string>('');
  const [productTab, setProductTab] = useState<'ALL' | 'SELECTED'>('ALL');
  const [isPinnedSelectedOpen, setIsPinnedSelectedOpen] = useState<boolean>(true);
  const [boSearch, setBoSearch] = useState<string>('');

  useEffect(() => {
    if (!isOpen) return;
    const nextMap: Record<string, AuditExportProductSelection> = {};
    for (const sel of initialSelections) {
      nextMap[sel.productId] = {
        productId: sel.productId,
        businessObjectMode: sel.businessObjectMode,
        businessObjectIds: sel.businessObjectIds ? [...sel.businessObjectIds] : undefined
      };
    }
    setDraftMap(nextMap);
    const firstSelected = initialSelections[0]?.productId;
    const fallbackFirst = products[0]?.id || '';
    setFocusedProductId(firstSelected || fallbackFirst);
    setProductSearch('');
    setBoSearch('');
    setProductTab('ALL');
  }, [isOpen, initialSelections, products]);

  const selectedProducts = useMemo(
    () => products.filter((p) => Boolean(draftMap[p.id])),
    [products, draftMap]
  );

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (productTab === 'SELECTED' && !draftMap[p.id]) return false;
      if (!q) return true;
      const cleanName = formatCleanProductName(p).toLowerCase();
      return (
        cleanName.includes(q) ||
        (p.productName || '').toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q)
      );
    });
  }, [products, productSearch, productTab, draftMap]);

  const showPinnedSelected = productTab === 'ALL' && selectedProducts.length > 0;
  const remainingProducts = useMemo(() => {
    if (!showPinnedSelected || productSearch.trim().length > 0) {
      return filteredProducts;
    }
    return filteredProducts.filter((p) => !draftMap[p.id]);
  }, [showPinnedSelected, productSearch, filteredProducts, draftMap]);

  const focusedProduct = useMemo(
    () => products.find((p) => p.id === focusedProductId) || filteredProducts[0] || null,
    [products, focusedProductId, filteredProducts]
  );

  const focusedSupportedBos = useMemo(
    () => (focusedProduct ? getSupportedBos(focusedProduct) : []),
    [focusedProduct]
  );

  const focusedUnsupportedCount = useMemo(() => {
    if (!focusedProduct) return 0;
    return (focusedProduct.businessObjects || []).length - focusedSupportedBos.length;
  }, [focusedProduct, focusedSupportedBos]);

  const filteredBos = useMemo(() => {
    const q = boSearch.trim().toLowerCase();
    if (!q) return focusedSupportedBos;
    return focusedSupportedBos.filter(
      (bo) => bo.displayName.toLowerCase().includes(q) || bo.id.toLowerCase().includes(q)
    );
  }, [focusedSupportedBos, boSearch]);

  const summary = useMemo(() => {
    const selectedList = Object.values(draftMap);
    let totalBos = 0;
    for (const sel of selectedList) {
      const p = products.find((item) => item.id === sel.productId);
      if (!p) continue;
      const supported = getSupportedBos(p);
      if (!p.requiresBusinessObjectType || supported.length === 0) {
        totalBos += 1;
      } else if (sel.businessObjectMode === 'ALL') {
        totalBos += supported.length;
      } else {
        totalBos += (sel.businessObjectIds || []).length;
      }
    }
    return { productCount: selectedList.length, boCount: totalBos };
  }, [draftMap, products]);

  if (!isOpen) return null;

  const toggleProduct = (prod: CatalogProduct) => {
    setFocusedProductId(prod.id);
    setBoSearch('');
    setDraftMap((prev) => {
      const next = { ...prev };
      if (next[prod.id]) {
        delete next[prod.id];
      } else {
        next[prod.id] = {
          productId: prod.id,
          businessObjectMode: 'ALL'
        };
      }
      return next;
    });
  };

  const setProductMode = (prod: CatalogProduct, mode: 'ALL' | 'SELECTED') => {
    const supported = getSupportedBos(prod);
    setDraftMap((prev) => ({
      ...prev,
      [prod.id]: {
        productId: prod.id,
        businessObjectMode: mode,
        businessObjectIds:
          mode === 'SELECTED'
            ? prev[prod.id]?.businessObjectIds && prev[prod.id].businessObjectIds!.length > 0
              ? prev[prod.id].businessObjectIds
              : supported.slice(0, 1).map((b) => b.id)
            : undefined
      }
    }));
  };

  const toggleBo = (prod: CatalogProduct, boId: string) => {
    setDraftMap((prev) => {
      const existing = prev[prod.id] || {
        productId: prod.id,
        businessObjectMode: 'SELECTED' as const,
        businessObjectIds: []
      };
      const currentIds = new Set(existing.businessObjectIds || []);
      if (currentIds.has(boId)) {
        currentIds.delete(boId);
      } else {
        currentIds.add(boId);
      }
      return {
        ...prev,
        [prod.id]: {
          productId: prod.id,
          businessObjectMode: 'SELECTED',
          businessObjectIds: Array.from(currentIds)
        }
      };
    });
  };

  const selectAllFilteredBos = (prod: CatalogProduct) => {
    setDraftMap((prev) => {
      const existing = prev[prod.id]?.businessObjectIds || [];
      const merged = new Set(existing);
      for (const bo of filteredBos) merged.add(bo.id);
      return {
        ...prev,
        [prod.id]: {
          productId: prod.id,
          businessObjectMode: 'SELECTED',
          businessObjectIds: Array.from(merged)
        }
      };
    });
  };

  const clearFocusedBos = (prod: CatalogProduct) => {
    setDraftMap((prev) => ({
      ...prev,
      [prod.id]: {
        productId: prod.id,
        businessObjectMode: 'SELECTED',
        businessObjectIds: []
      }
    }));
  };

  const selectAllProducts = () => {
    const next: Record<string, AuditExportProductSelection> = { ...draftMap };
    for (const p of filteredProducts) {
      if (!next[p.id]) {
        next[p.id] = { productId: p.id, businessObjectMode: 'ALL' };
      }
    }
    setDraftMap(next);
  };

  const clearAllProducts = () => {
    setDraftMap({});
  };

  const handleApply = () => {
    // Filter out any product in SELECTED mode that has 0 BOs selected
    const valid = Object.values(draftMap).filter((sel) => {
      if (sel.businessObjectMode === 'SELECTED') {
        return Array.isArray(sel.businessObjectIds) && sel.businessObjectIds.length > 0;
      }
      return true;
    });
    onApply(valid);
    onClose();
  };

  const focusedSelection = focusedProduct ? draftMap[focusedProduct.id] : undefined;
  const focusedSelectedBoSet = new Set(focusedSelection?.businessObjectIds || []);

  const renderProductRow = (prod: CatalogProduct, keyPrefix = 'list') => {
    const sel = draftMap[prod.id];
    const isChecked = Boolean(sel);
    const isFocused = focusedProduct?.id === prod.id;
    const supported = getSupportedBos(prod);
    const countLabel = !prod.requiresBusinessObjectType || supported.length === 0
      ? 'All events'
      : sel?.businessObjectMode === 'SELECTED'
        ? `${(sel.businessObjectIds || []).length}/${supported.length}`
        : `${supported.length} objects`;

    return (
      <div
        key={`${keyPrefix}-${prod.id}`}
        onClick={() => {
          setFocusedProductId(prod.id);
          setBoSearch('');
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          padding: '0.5rem 0.6rem',
          borderRadius: '7px',
          cursor: 'pointer',
          marginBottom: '0.15rem',
          backgroundColor: isFocused
            ? 'rgba(37, 99, 235, 0.1)'
            : isChecked
              ? 'rgba(16, 185, 129, 0.06)'
              : 'transparent',
          border: isFocused
            ? '1px solid rgba(37, 99, 235, 0.35)'
            : '1px solid transparent'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0, flex: 1 }}>
          <input
            type="checkbox"
            checked={isChecked}
            onChange={(e) => {
              e.stopPropagation();
              toggleProduct(prod);
            }}
            onClick={(e) => e.stopPropagation()}
            style={{ cursor: 'pointer', flexShrink: 0 }}
          />
          <span
            style={{
              fontSize: '0.8rem',
              fontWeight: isFocused || isChecked ? 600 : 500,
              color: 'var(--text-primary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap'
            }}
            title={formatCleanProductName(prod)}
          >
            {formatCleanProductName(prod)}
          </span>
        </div>
        <span
          style={{
            fontSize: '0.68rem',
            fontWeight: 600,
            padding: '0.12rem 0.42rem',
            borderRadius: '9999px',
            flexShrink: 0,
            backgroundColor: isChecked ? 'rgba(37, 99, 235, 0.12)' : 'rgba(148, 163, 184, 0.16)',
            color: isChecked ? '#1D4ED8' : 'var(--text-secondary)'
          }}
        >
          {countLabel}
        </span>
      </div>
    );
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem'
      }}
      onClick={onClose}
    >
      <div
        className="glass-panel"
        style={{
          width: '100%',
          maxWidth: '960px',
          height: '80vh',
          maxHeight: '720px',
          backgroundColor: 'var(--bg-primary, #ffffff)',
          borderRadius: '12px',
          border: '1px solid var(--border-color, #E2E8F0)',
          boxShadow: '0 24px 48px rgba(15, 23, 42, 0.22)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '1rem 1.25rem',
            borderBottom: '1px solid var(--border-color, #E2E8F0)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Layers size={18} style={{ color: 'var(--accent-blue, #2563EB)' }} />
            <div>
              <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Select Audit Products & Business Objects
              </h3>
              <p style={{ margin: 0, fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                Choose one or more Oracle Fusion products, then select All or specific Business Objects.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--text-secondary)',
              padding: '0.25rem',
              borderRadius: '6px'
            }}
            title="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Dual-Pane Body */}
        <div style={{ display: 'grid', gridTemplateColumns: '340px 1fr', flex: 1, minHeight: 0 }}>
          {/* Left Pane: 78 Products */}
          <div
            style={{
              borderRight: '1px solid var(--border-color, #E2E8F0)',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              backgroundColor: 'var(--bg-secondary, #F8FAFC)'
            }}
          >
            <div style={{ padding: '0.75rem', borderBottom: '1px solid var(--border-color, #E2E8F0)', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div style={{ position: 'relative' }}>
                <Search size={14} style={{ position: 'absolute', left: '0.6rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  className="form-input"
                  placeholder={`Search ${products.length} products...`}
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  style={{ width: '100%', paddingLeft: '1.9rem', fontSize: '0.8rem', height: '32px' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                <div style={{ display: 'flex', gap: '0.25rem' }}>
                  <button
                    type="button"
                    onClick={() => setProductTab('ALL')}
                    style={{
                      padding: '0.2rem 0.55rem',
                      fontSize: '0.72rem',
                      fontWeight: 600,
                      borderRadius: '6px',
                      border: '1px solid var(--border-color, #E2E8F0)',
                      backgroundColor: productTab === 'ALL' ? '#2563EB' : 'transparent',
                      color: productTab === 'ALL' ? '#FFFFFF' : 'var(--text-secondary)',
                      cursor: 'pointer'
                    }}
                  >
                    All ({products.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setProductTab('SELECTED')}
                    style={{
                      padding: '0.2rem 0.55rem',
                      fontSize: '0.72rem',
                      fontWeight: 600,
                      borderRadius: '6px',
                      border: '1px solid var(--border-color, #E2E8F0)',
                      backgroundColor: productTab === 'SELECTED' ? '#2563EB' : 'transparent',
                      color: productTab === 'SELECTED' ? '#FFFFFF' : 'var(--text-secondary)',
                      cursor: 'pointer'
                    }}
                  >
                    Selected ({summary.productCount})
                  </button>
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', fontSize: '0.72rem' }}>
                  <button
                    type="button"
                    onClick={selectAllProducts}
                    style={{ background: 'none', border: 'none', color: '#2563EB', cursor: 'pointer', padding: 0, fontWeight: 600 }}
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={clearAllProducts}
                    style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 0 }}
                  >
                    Clear
                  </button>
                </div>
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '0.4rem' }}>
              {showPinnedSelected && (
                <div
                  style={{
                    marginBottom: '0.5rem',
                    paddingBottom: '0.45rem',
                    borderBottom: '1px solid var(--border-color, #E2E8F0)',
                    backgroundColor: 'rgba(16, 185, 129, 0.04)',
                    borderRadius: '8px',
                    border: '1px solid rgba(16, 185, 129, 0.22)'
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setIsPinnedSelectedOpen((prev) => !prev)}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '0.42rem 0.55rem',
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      color: '#047857',
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      letterSpacing: '0.02em',
                      textTransform: 'uppercase'
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                      {isPinnedSelectedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      Selected ({selectedProducts.length})
                    </span>
                    <span style={{ fontSize: '0.68rem', fontWeight: 500, textTransform: 'none', color: 'var(--text-secondary)' }}>
                      {isPinnedSelectedOpen ? 'Hide' : 'Show'}
                    </span>
                  </button>

                  {isPinnedSelectedOpen && (
                    <div style={{ padding: '0 0.25rem 0.25rem', maxHeight: '190px', overflowY: 'auto' }}>
                      {selectedProducts.map((prod) => renderProductRow(prod, 'pinned'))}
                    </div>
                  )}
                </div>
              )}

              {showPinnedSelected && remainingProducts.length > 0 && (
                <div
                  style={{
                    padding: '0.2rem 0.45rem 0.35rem',
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.03em',
                    color: 'var(--text-muted)'
                  }}
                >
                  {productSearch.trim() ? `Search Results (${remainingProducts.length})` : `All Products (${remainingProducts.length})`}
                </div>
              )}

              {remainingProducts.length === 0 ? (
                <div style={{ padding: '1.5rem 0.75rem', textAlign: 'center', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  {showPinnedSelected && !productSearch.trim()
                    ? 'All products are selected above.'
                    : 'No products match your filter.'}
                </div>
              ) : (
                remainingProducts.map((prod) => renderProductRow(prod, 'list'))
              )}
            </div>
          </div>

          {/* Right Pane: Business Objects for Focused Product */}
          <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, padding: '1rem 1.25rem' }}>
            {!focusedProduct ? (
              <div style={{ margin: 'auto', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                Select a product on the left to configure its business objects.
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', marginBottom: '0.85rem' }}>
                  <div>
                    <div style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                      {formatCleanProductName(focusedProduct)}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                      {focusedSelection
                        ? 'Included in export scope'
                        : 'Not currently selected — check the product or click Include'}
                    </div>
                  </div>

                  {!focusedSelection ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => toggleProduct(focusedProduct)}
                      style={{ fontSize: '0.78rem', padding: '0.35rem 0.75rem' }}
                    >
                      + Include Product
                    </button>
                  ) : (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.3rem',
                        fontSize: '0.72rem',
                        fontWeight: 600,
                        color: '#047857',
                        backgroundColor: 'rgba(16, 185, 129, 0.12)',
                        padding: '0.25rem 0.6rem',
                        borderRadius: '9999px'
                      }}
                    >
                      <Check size={12} /> Selected
                    </span>
                  )}
                </div>

                {!focusedProduct.requiresBusinessObjectType || focusedSupportedBos.length === 0 ? (
                  <div
                    style={{
                      padding: '1.25rem',
                      borderRadius: '8px',
                      backgroundColor: 'rgba(37, 99, 235, 0.06)',
                      border: '1px solid rgba(37, 99, 235, 0.18)',
                      fontSize: '0.82rem',
                      color: 'var(--text-secondary)',
                      lineHeight: 1.5
                    }}
                  >
                    <strong>All Platform Events Included Automatically</strong>
                    <p style={{ margin: '0.35rem 0 0 0' }}>
                      {formatCleanProductName(focusedProduct)} does not require selecting individual business objects.
                      When included, all audit events for this product in your date range will be exported.
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Mode Toggle: All vs Selected */}
                    <div
                      style={{
                        display: 'flex',
                        gap: '0.5rem',
                        marginBottom: '0.85rem',
                        padding: '0.3rem',
                        borderRadius: '8px',
                        backgroundColor: 'var(--bg-secondary, #F1F5F9)',
                        border: '1px solid var(--border-color, #E2E8F0)'
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setProductMode(focusedProduct, 'ALL')}
                        style={{
                          flex: 1,
                          padding: '0.45rem 0.75rem',
                          borderRadius: '6px',
                          border: 'none',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          backgroundColor:
                            !focusedSelection || focusedSelection.businessObjectMode === 'ALL'
                              ? '#2563EB'
                              : 'transparent',
                          color:
                            !focusedSelection || focusedSelection.businessObjectMode === 'ALL'
                              ? '#FFFFFF'
                              : 'var(--text-secondary)'
                        }}
                      >
                        All Business Objects ({focusedSupportedBos.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setProductMode(focusedProduct, 'SELECTED')}
                        style={{
                          flex: 1,
                          padding: '0.45rem 0.75rem',
                          borderRadius: '6px',
                          border: 'none',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          backgroundColor:
                            focusedSelection?.businessObjectMode === 'SELECTED'
                              ? '#2563EB'
                              : 'transparent',
                          color:
                            focusedSelection?.businessObjectMode === 'SELECTED'
                              ? '#FFFFFF'
                              : 'var(--text-secondary)'
                        }}
                      >
                        Selected Business Objects
                        {focusedSelection?.businessObjectMode === 'SELECTED'
                          ? ` (${focusedSelectedBoSet.size})`
                          : ''}
                      </button>
                    </div>

                    {!focusedSelection || focusedSelection.businessObjectMode === 'ALL' ? (
                      <div
                        style={{
                          padding: '1.25rem',
                          borderRadius: '8px',
                          backgroundColor: 'var(--bg-secondary, #F8FAFC)',
                          border: '1px solid var(--border-color, #E2E8F0)',
                          fontSize: '0.82rem',
                          color: 'var(--text-secondary)',
                          lineHeight: 1.5
                        }}
                      >
                        All <strong>{focusedSupportedBos.length}</strong> supported business objects for{' '}
                        <strong>{formatCleanProductName(focusedProduct)}</strong> will be included in the export.
                        Switch to <strong>Selected Business Objects</strong> above if you only want specific objects.
                      </div>
                    ) : (
                      <>
                        {/* BO Search & Bulk Controls */}
                        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.6rem' }}>
                          <div style={{ position: 'relative', flex: 1 }}>
                            <Search size={14} style={{ position: 'absolute', left: '0.6rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                            <input
                              type="text"
                              className="form-input"
                              placeholder={`Filter ${focusedSupportedBos.length} business objects...`}
                              value={boSearch}
                              onChange={(e) => setBoSearch(e.target.value)}
                              style={{ width: '100%', paddingLeft: '1.9rem', fontSize: '0.8rem', height: '32px' }}
                            />
                          </div>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => selectAllFilteredBos(focusedProduct)}
                            style={{ fontSize: '0.75rem', height: '32px', padding: '0 0.65rem' }}
                          >
                            Select Filtered ({filteredBos.length})
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => clearFocusedBos(focusedProduct)}
                            style={{ fontSize: '0.75rem', height: '32px', padding: '0 0.65rem' }}
                          >
                            Clear
                          </button>
                        </div>

                        {focusedSelectedBoSet.size === 0 && (
                          <div style={{ fontSize: '0.75rem', color: '#D97706', marginBottom: '0.45rem' }}>
                            Select at least one business object, or switch back to &quot;All Business Objects&quot;.
                          </div>
                        )}

                        <div
                          style={{
                            flex: 1,
                            overflowY: 'auto',
                            border: '1px solid var(--border-color, #E2E8F0)',
                            borderRadius: '8px',
                            padding: '0.4rem',
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
                            gap: '0.25rem',
                            alignContent: 'start'
                          }}
                        >
                          {filteredBos.map((bo) => {
                            const checked = focusedSelectedBoSet.has(bo.id);
                            return (
                              <label
                                key={bo.id}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '0.45rem',
                                  padding: '0.4rem 0.5rem',
                                  borderRadius: '6px',
                                  cursor: 'pointer',
                                  fontSize: '0.78rem',
                                  backgroundColor: checked ? 'rgba(37, 99, 235, 0.08)' : 'transparent',
                                  color: 'var(--text-primary)'
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleBo(focusedProduct, bo.id)}
                                  style={{ cursor: 'pointer', flexShrink: 0 }}
                                />
                                <span
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap'
                                  }}
                                  title={bo.displayName}
                                >
                                  {bo.displayName}
                                </span>
                              </label>
                            );
                          })}
                        </div>

                        {focusedUnsupportedCount > 0 && (
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.4rem' }}>
                            {focusedUnsupportedCount} unsupported business object{focusedUnsupportedCount === 1 ? '' : 's'} hidden.
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '0.85rem 1.25rem',
            borderTop: '1px solid var(--border-color, #E2E8F0)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '1rem',
            backgroundColor: 'var(--bg-secondary, #F8FAFC)'
          }}
        >
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            <strong style={{ color: 'var(--text-primary)' }}>{summary.productCount}</strong>{' '}
            {summary.productCount === 1 ? 'product' : 'products'} ·{' '}
            <strong style={{ color: 'var(--text-primary)' }}>{summary.boCount}</strong>{' '}
            {summary.boCount === 1 ? 'business object' : 'business objects'} selected
            {summary.boCount > 150 && (
              <span style={{ marginLeft: '0.5rem', color: '#D97706', fontSize: '0.75rem' }}>
                (Large scope — runs in background)
              </span>
            )}
          </div>

          <div style={{ display: 'flex', gap: '0.6rem' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose} style={{ fontSize: '0.82rem' }}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleApply}
              disabled={summary.productCount === 0}
              style={{ fontSize: '0.82rem' }}
            >
              Apply Scope
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
