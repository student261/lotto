// =============================================================
// Georgia Lottery Official 2-Page Day Report Renderer
// Exact Match to AMIGO FOOD MART LT System Software Specification
// =============================================================

import { getDayReportData, generateLiveDayReport } from './dayReportData.js';
import { saveState, formatDisplayPackNumber, formatScratchProfitDisplay } from './data.js';
import { formatStorePackNumber } from './lotteryEngine.js';
import { saveDayReportToDB } from './dbSync.js';

/**
 * Populates a DOM tree (either print section or modal preview) with Day Report data
 */
export function populateDayReportDOM(reportData, rootElement = document) {
  if (!reportData) return;
  const formatReportPack = (packOrItem) => {
    if (reportData.lotteryJurisdiction || reportData.storeId) {
      return formatStorePackNumber(packOrItem, '', reportData.lotteryJurisdiction || null, reportData.storeId || null);
    }
    return formatDisplayPackNumber(packOrItem, '');
  };

  // 1. Header (Page 1)
  const p1TotalTitle = rootElement.querySelector('#drP1TotalTitle') || rootElement.querySelector('.dr-total-title');
  if (p1TotalTitle) {
    p1TotalTitle.textContent = `Total $${Number(reportData.totalScratcherSales || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  const p1StoreName = rootElement.querySelector('#drP1StoreName') || rootElement.querySelector('.dr-store-name');
  if (p1StoreName) p1StoreName.textContent = reportData.storeName || '';

  const p1StoreAddr = rootElement.querySelector('#drP1StoreAddr') || rootElement.querySelector('.dr-store-addr');
  if (p1StoreAddr) p1StoreAddr.textContent = reportData.storeAddress || '';

  const p1UserId = rootElement.querySelector('#drP1UserId') || rootElement.querySelector('.dr-user-id');
  if (p1UserId) p1UserId.textContent = reportData.userId ? `User ID: ${reportData.userId}` : '';

  const p1Heading = rootElement.querySelector('#drReportHeadingText') || rootElement.querySelector('.dr-report-heading');
  const baseHeading = reportData.reportHeading || (reportData.isDailyMode ? 'Day Report' : 'Shift Report');
  if (p1Heading) {
    p1Heading.textContent = (reportData.isCorrected && reportData.versionLabel)
      ? `${baseHeading}${reportData.versionLabel}`
      : baseHeading;
  }

  const p1Timestamp = rootElement.querySelector('#drP1Timestamp') || rootElement.querySelector('.dr-timestamp-line');
  if (p1Timestamp) {
    p1Timestamp.innerHTML = `${reportData.reportDate}&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;${reportData.reportTime}`;
  }

  // Header (Page 2)
  const p2StoreName = rootElement.querySelector('#drP2StoreName');
  if (p2StoreName) p2StoreName.textContent = reportData.storeName || '';

  const p2StoreAddr = rootElement.querySelector('#drP2StoreAddr');
  if (p2StoreAddr) p2StoreAddr.textContent = reportData.storeAddress || '';

  const p2UserId = rootElement.querySelector('#drP2UserId');
  if (p2UserId) p2UserId.textContent = reportData.userId ? `User ID: ${reportData.userId}` : '';

  const p2Heading = rootElement.querySelector('#drP2HeadingText');
  if (p2Heading) {
    p2Heading.textContent = `${baseHeading} (Page 2)`;
  }

  const p2Timestamp = rootElement.querySelector('#drP2Timestamp');
  if (p2Timestamp) {
    p2Timestamp.innerHTML = `${reportData.reportDate}&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;${reportData.reportTime}`;
  }

  // Box rows rendering helper
  function renderBoxRows(boxes, tbodyEl) {
    if (!tbodyEl) return;
    tbodyEl.innerHTML = '';

    if (!boxes || boxes.length === 0) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td colspan="7" style="text-align: center; padding: 18px 12px; color: #64748b; font-style: italic; font-size: 11px;">
          No active scratcher dispenser boxes recorded in this ${reportData.isDailyMode ? 'day' : 'shift'}. (Tap any box on main screen to activate packs)
        </td>
      `;
      tbodyEl.appendChild(tr);
      return;
    }

    boxes.forEach(item => {
      const displayName = item.name || item.game || '';
      // Empty slot row — displayed per user request
      if (item.isEmpty) {
        const tr = document.createElement('tr');
        tr.className = 'dr-row-empty';
        tr.innerHTML = `
          <td class="dr-box-num">${item.box}</td>
          <td class="dr-pack-num" style="color: #64748b;">${item.pack && item.pack !== '---' ? item.pack : '---'}</td>
          <td class="dr-game-name" style="color: #64748b;">${displayName || 'EMPTY'}</td>
          <td class="dr-num-cell" style="color: #64748b;">${item.open ?? '-'}</td>
          <td class="dr-num-cell" style="color: #64748b;">${item.close ?? '-'}</td>
          <td class="dr-num-cell" style="color: #64748b;">-</td>
          <td class="dr-num-cell" style="color: #64748b;">0</td>
        `;
        tbodyEl.appendChild(tr);
        return;
      }

      if (item.isMultiPack && item.subRows && item.subRows.length > 0) {
        // Multi-pack box (e.g. Box 6 with green row 1 and red row 2)
        item.subRows.forEach((sr, idx) => {
          const tr = document.createElement('tr');
          if (sr.highlight === 'green') tr.className = 'dr-row-green';
          else if (sr.highlight === 'red' || sr.isSoldOut) tr.className = 'dr-row-red';
          else if (sr.highlight === 'purple' || sr.isReturned) tr.className = 'dr-row-purple';

          const boxCol = idx === 0 
            ? `<td class="dr-box-num" rowspan="${item.subRows.length}">${item.box}</td>` 
            : '';

          const srName = sr.name || sr.game || '';
          const srBadge = sr.soldLabel ? ` <span class="dr-badge-sold-out">${sr.soldLabel}</span>` : '';
          const srCorrBadge = sr.isCorrected ? ` <span class="dr-badge-corrected" style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;margin-left:4px;">Corrected</span>` : '';
          tr.innerHTML = `
            ${boxCol}
            <td class="dr-pack-num">${formatReportPack(sr.pack)}</td>
            <td class="dr-game-name">${srName}${srBadge}${srCorrBadge}</td>
            <td class="dr-num-cell">${sr.open ?? ''}</td>
            <td class="dr-num-cell">${sr.close ?? ''}</td>
            <td class="dr-num-cell">${sr.price ?? ''}</td>
            <td class="dr-num-cell">${sr.total ?? ''}</td>
          `;
          tbodyEl.appendChild(tr);
        });
        return;
      }

      // Standard single-pack box
      const tr = document.createElement('tr');
      if (item.highlight === 'green') tr.className = 'dr-row-green';
      else if (item.highlight === 'red' || item.isSoldOut) tr.className = 'dr-row-red';
      else if (item.highlight === 'purple' || item.isReturned) tr.className = 'dr-row-purple';

      const badgeHtml = item.soldLabel ? ` <span class="dr-badge-sold-out">${item.soldLabel}</span>` : '';
      const corrBadgeHtml = item.isCorrected ? ` <span class="dr-badge-corrected" style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;margin-left:4px;">Corrected</span>` : '';
      tr.innerHTML = `
        <td class="dr-box-num">${item.box}</td>
        <td class="dr-pack-num">${formatReportPack(item.pack)}</td>
        <td class="dr-game-name">${displayName}${badgeHtml}${corrBadgeHtml}</td>
        <td class="dr-num-cell">${item.open ?? ''}</td>
        <td class="dr-num-cell">${item.close ?? ''}</td>
        <td class="dr-num-cell">${item.price ?? ''}</td>
        <td class="dr-num-cell">${item.total ?? ''}</td>
      `;
      tbodyEl.appendChild(tr);
    });
  }

  // Partition boxes: Page 1 takes up to 50 rows; remaining boxes go to Page 2
  const allBoxes = reportData.boxes || [];
  let rowCount = 0;
  let splitIndex = allBoxes.length;

  for (let i = 0; i < allBoxes.length; i++) {
    const item = allBoxes[i];
    const itemRows = (item.isMultiPack && item.subRows && item.subRows.length > 0) ? item.subRows.length : 1;
    if (rowCount + itemRows > 50) {
      splitIndex = i;
      break;
    }
    rowCount += itemRows;
  }

  const p1Boxes = allBoxes.slice(0, splitIndex);
  const p2Boxes = allBoxes.slice(splitIndex);

  // 2. Table Page 1
  const p1Tbody = rootElement.querySelector('#drP1TableBody') || rootElement.querySelectorAll('.dr-table tbody')[0];
  renderBoxRows(p1Boxes, p1Tbody);

  // 3. Table Page 2
  const p2Tbody = rootElement.querySelector('#drP2TableBody') || rootElement.querySelectorAll('.dr-table tbody')[1];
  const p2Table = p2Tbody ? (rootElement.querySelector('#drP2Table') || p2Tbody.closest('.dr-table')) : null;
  if (p2Tbody) {
    if (p2Boxes.length > 0) {
      if (p2Table) p2Table.style.display = 'table';
      renderBoxRows(p2Boxes, p2Tbody);
    } else {
      if (p2Table) p2Table.style.display = 'none';
      p2Tbody.innerHTML = '';
    }
  }

  // 4. Financial Summary
  const setEl = (id, val) => {
    const el = rootElement.querySelector(id);
    if (el) el.textContent = val;
  };

  const fmt = (num) => `$${Number(num || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  setEl('#drFinTotal', fmt(reportData.totalScratcherSales));
  setEl('#drFinCashes', fmt(reportData.cashes));
  setEl('#drFinOnline', fmt(reportData.onlineSales));
  setEl('#drFinOnlineCashes', fmt(reportData.onlineCashes));
  setEl('#drFinTotalSales', fmt(reportData.totalSales));
  setEl('#drFinTotalCashes', fmt(reportData.totalCashes));
  setEl('#drFinTotalDrop', fmt(reportData.totalDrop));
  setEl('#drFinScratchProfit', formatScratchProfitDisplay(reportData.scratchProfit));

  // 5. Inventory Stats
  const inv = reportData.inventoryStats || {};
  setEl('#drStatOpening', inv.openingCount ?? 0);
  setEl('#drStatEnding', inv.endingCount ?? 0);
  setEl('#drStatActivations', inv.activations ?? 0);
  setEl('#drStatSold', inv.sold ?? 0);
  setEl('#drStatDiscontinued', inv.discontinued ?? 0);
  setEl('#drStatRemoved', inv.removed ?? '-');
  setEl('#drStatBackInv', inv.backInventory ?? 0);
  setEl('#drStatTotalInv', inv.totalInventory ?? 0);
  setEl('#drStatActiveVal', fmt(inv.activeValue ?? 0));

  // 6. Activations Subtable
  const actTbody = rootElement.querySelector('#drActivationsTableBody');
  if (actTbody) {
    actTbody.innerHTML = '';
    if (!reportData.activations || reportData.activations.length === 0) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="5" style="padding: 4px 8px; color: #64748b; font-style: italic; font-size: 9.5px; text-align: center;">None (No new activations ${reportData.isDailyMode ? 'today' : 'this shift'})</td>`;
      actTbody.appendChild(tr);
    } else {
      reportData.activations.forEach(act => {
        const tr = document.createElement('tr');
        tr.className = 'dr-row-green';
        tr.innerHTML = `
          <td class="dr-box-num">${act.box}</td>
          <td class="dr-time-cell">${act.time || ''}</td>
          <td class="dr-pack-num">${formatReportPack(act)}</td>
          <td class="dr-num-cell">${act.price || ''}</td>
          <td class="dr-game-name">${act.name || ''}</td>
        `;
        actTbody.appendChild(tr);
      });
    }
  }

  // 7. Sold Subtable
  const soldTbody = rootElement.querySelector('#drSoldTableBody');
  if (soldTbody) {
    soldTbody.innerHTML = '';
    if (!reportData.soldOut || reportData.soldOut.length === 0) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="4" style="padding: 4px 8px; color: #64748b; font-style: italic; font-size: 9.5px; text-align: center;">None (No packs sold out ${reportData.isDailyMode ? 'today' : 'this shift'})</td>`;
      soldTbody.appendChild(tr);
    } else {
      reportData.soldOut.forEach(sold => {
        const tr = document.createElement('tr');
        tr.className = 'dr-row-red';
        tr.innerHTML = `
          <td class="dr-box-num">${sold.box}</td>
          <td class="dr-pack-num">${formatReportPack(sold)}</td>
          <td class="dr-num-cell">${sold.price || ''}</td>
          <td class="dr-game-name">${sold.name || ''}</td>
        `;
        soldTbody.appendChild(tr);
      });
    }
  }
}

/**
 * Generates an interactive preview inside the Day Report Modal (Matching Video 03:38 - 04:00)
 */
export function renderDayReportModalPreview(reportData, state = null, onRefresh = null) {
  const container = document.getElementById('dayReportPreviewContainer');
  if (!container) return;

  // Clone sheets from the print section to ensure 100% visual parity
  const printSection = document.getElementById('dayReportPrintSection');
  if (!printSection) return;

  // First ensure print section has the latest data
  populateDayReportDOM(reportData, printSection);

  // 1. Clear and Render Sheets
  container.innerHTML = '';

  const sheetsWrapper = document.createElement('div');
  sheetsWrapper.className = 'dr-sheets-wrapper';
  sheetsWrapper.id = 'drSheetsWrapper';

  let p1Sheet = null;
  let p2Sheet = null;

  try {
    const p1Source = printSection.querySelector('#dayReportSheetPage1');
    if (p1Source) {
      p1Sheet = p1Source.cloneNode(true);
      p1Sheet.removeAttribute('id');
      p1Sheet.classList.add('dr-preview-sheet');
      sheetsWrapper.appendChild(p1Sheet);
    }

    const p2Source = printSection.querySelector('#dayReportSheetPage2');
    if (p2Source) {
      p2Sheet = p2Source.cloneNode(true);
      p2Sheet.removeAttribute('id');
      p2Sheet.classList.add('dr-preview-sheet');
      sheetsWrapper.appendChild(p2Sheet);
    }
  } catch (err) {
    console.error('Error cloning Day Report sheet for preview:', err);
  }

  container.appendChild(sheetsWrapper);

  // 3. Integrated Document Toolbar Logic (No floating overlap over table!)
  const floatPrint = document.getElementById('drFloatPrintBtn');
  const floatSave = document.getElementById('drFloatSaveBtn');
  const floatPrev = document.getElementById('drFloatPrevBtn');
  const floatNext = document.getElementById('drFloatNextBtn');
  const floatIndicator = document.getElementById('drFloatPageIndicator');
  const floatZoomOut = document.getElementById('drFloatZoomOutBtn');
  const floatZoomIn = document.getElementById('drFloatZoomInBtn');
  const floatFit = document.getElementById('drFloatFitBtn');
  const zoomText = document.getElementById('drZoomLevelText');

  if (floatIndicator) {
    floatIndicator.textContent = '1 / 2';
  }

  if (floatPrint) {
    floatPrint.onclick = () => printDayReport(reportData);
  }
  if (floatSave) {
    floatSave.onclick = () => printDayReport(reportData);
  }
  if (floatPrev) {
    floatPrev.onclick = () => {
      container.scrollTo({ top: 0, behavior: 'smooth' });
      if (floatIndicator) floatIndicator.textContent = '1 / 2';
    };
  }
  if (floatNext) {
    floatNext.onclick = () => {
      const offset = p1Sheet ? (p1Sheet.offsetHeight + 24) : 800;
      container.scrollTo({ top: offset, behavior: 'smooth' });
      if (floatIndicator) floatIndicator.textContent = '2 / 2';
    };
  }

  let currentZoom = 1.0;
  const updateZoomDisplay = () => {
    if (zoomText) zoomText.textContent = `${Math.round(currentZoom * 100)}%`;
  };

  if (floatZoomIn) {
    floatZoomIn.onclick = () => {
      currentZoom = Math.min(1.35, currentZoom + 0.1);
      sheetsWrapper.style.transform = `scale(${currentZoom})`;
      sheetsWrapper.style.transformOrigin = 'top center';
      updateZoomDisplay();
    };
  }
  if (floatZoomOut) {
    floatZoomOut.onclick = () => {
      currentZoom = Math.max(0.65, currentZoom - 0.1);
      sheetsWrapper.style.transform = `scale(${currentZoom})`;
      sheetsWrapper.style.transformOrigin = 'top center';
      updateZoomDisplay();
    };
  }
  if (floatFit) {
    floatFit.onclick = () => {
      currentZoom = (currentZoom === 1.0) ? 0.85 : 1.0;
      sheetsWrapper.style.transform = `scale(${currentZoom})`;
      sheetsWrapper.style.transformOrigin = 'top center';
      updateZoomDisplay();
    };
  }

  container.onscroll = () => {
    if (!floatIndicator) return;
    const threshold = p1Sheet ? (p1Sheet.offsetHeight / 2) : 400;
    if (container.scrollTop > threshold) {
      floatIndicator.textContent = '2 / 2';
    } else {
      floatIndicator.textContent = '1 / 2';
    }
  };
}

/**
 * Triggers official 2-page print dialog
 */
export function printDayReport(reportData, sfx = null) {
  const printSection = document.getElementById('dayReportPrintSection');
  if (printSection) {
    populateDayReportDOM(reportData, printSection);
  }

  // Set Letter Portrait print page size with strict 2-page break rules
  let styleEl = document.getElementById('dynamicDayReportPrintStyle');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'dynamicDayReportPrintStyle';
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = `
    @page {
      size: letter portrait !important;
      margin: 8mm 10mm !important;
    }
    @media print {
      html, body, body:has(dialog[open]) {
        overflow: visible !important;
        height: auto !important;
        max-height: none !important;
      }
      .day-report-sheet.page-1 {
        page-break-after: always !important;
        break-after: page !important;
        page-break-inside: avoid !important;
        break-inside: avoid !important;
      }
      .day-report-sheet.page-2 {
        page-break-before: always !important;
        break-before: page !important;
        page-break-inside: avoid !important;
        break-inside: avoid !important;
      }
    }
  `;

  document.body.classList.remove('print-fullpage-report');
  document.body.classList.add('print-day-report');

  if (sfx && typeof sfx.chime === 'function') {
    sfx.chime();
  }

  window.print();
}

// Clean up print classes automatically after printing
window.addEventListener('afterprint', () => {
  document.body.classList.remove('print-day-report');
  const styleEl = document.getElementById('dynamicDayReportPrintStyle');
  if (styleEl) styleEl.textContent = '';
});

/**
 * Helper to open the Day Report modal and initialize handlers
 */
export function openDayReportModal(getStateOrState, sfx = null, options = {}) {
  const getState = typeof getStateOrState === 'function' ? getStateOrState : () => getStateOrState;
  const modal = document.getElementById('dayReportModal');
  if (!modal) return;

  const targetDate = options?.targetDate || options?.date || null;
  const refreshModal = () => {
    const currentState = getState();
    const data = generateLiveDayReport(currentState, options);
    renderDayReportModalPreview(data, currentState, refreshModal);
    // Asynchronously save/backup day report to MySQL database and surface failures visibly
    const reportSavePayload = {
      ...data,
      storeId: currentState?.storeId || data?.storeId,
      clientReportId: data?.clientReportId || `day_${currentState?.storeId || data?.storeId || ''}_${data?.reportDate || ''}_r${Number(currentState?.serverRevision) || 0}_${Math.round((Number(data?.totalSales) || 0) * 100)}_${Array.isArray(data?.boxes) ? data.boxes.length : 0}`
    };
    saveDayReportToDB(reportSavePayload).then(ok => {
      if (!ok) {
        const notify = options.showToast || (typeof window !== 'undefined' ? window.showToast : null);
        if (notify) {
          notify('Day Report kept locally — database unavailable or sync pending.', 'warning', 'Saved in browser only');
        }
      }
    }).catch(() => {});
  };

  refreshModal();

  const modalCorrectBtn = document.getElementById('drModalCorrectBtn');
  if (modalCorrectBtn) {
    const canCorr = typeof options?.canCorrect === 'function'
      ? Boolean(options.canCorrect(getState()))
      : (typeof options?.canCorrect === 'boolean'
        ? options.canCorrect
        : Boolean(typeof window !== 'undefined' && typeof window.__canUserCorrectReports === 'function' && window.__canUserCorrectReports()));
    modalCorrectBtn.hidden = !canCorr;
    if (canCorr) modalCorrectBtn.style.removeProperty('display');
    else modalCorrectBtn.style.setProperty('display', 'none', 'important');
    modalCorrectBtn.onclick = canCorr
      ? () => {
          const opener = options?.onCorrectReport || (typeof window !== 'undefined' ? window.__openCorrectReportModal : null);
          if (typeof opener === 'function') {
            opener({ targetDate, onSaved: () => refreshModal() });
          }
        }
      : null;
  }

  const isDaily = getState()?.settings?.operationMode !== 'SHIFTS';
  const btnStartNew = document.getElementById('drReportStartNewShiftBtn');
  if (btnStartNew) {
    btnStartNew.innerHTML = isDaily ? '<span>✨</span> Start New Day' : '<span>🚀</span> Start New Shift';
  }
  const floatPrintBtn = document.getElementById('drFloatPrintBtn');
  if (floatPrintBtn) {
    const span = floatPrintBtn.querySelector('span');
    if (span) span.textContent = isDaily ? 'Print Day Report' : 'Print Shift Report';
  }

  if (sfx && typeof sfx.keypad === 'function') {
    sfx.keypad();
  }

  modal.showModal();
}

/**
 * Wires Day Report UI buttons across the application
 */
export function setupDayReportHandlers(getStateOrState, sfx = null, showToast = null, onUndo = null, onStartNewShift = null) {
  const getState = typeof getStateOrState === 'function' ? getStateOrState : () => getStateOrState;
  const menuBtn = document.getElementById('menuDayReportBtn');
  const modal = document.getElementById('dayReportModal');
  const closeBtn = document.getElementById('closeDayReportModalBtn');
  const closeBottomBtn = document.getElementById('closeDayReportBottomBtn');
  const printBtn = document.getElementById('btnPrintDayReportModalBtn');

  if (menuBtn) {
    menuBtn.addEventListener('click', (e) => {
      e.preventDefault();
      openDayReportModal(getState, sfx);
      if (showToast) {
        showToast('📄 Official 2-Page Day Report loaded', 'info');
      }
    });
  }

  if (closeBtn && modal) {
    closeBtn.addEventListener('click', () => modal.close());
  }

  if (closeBottomBtn && modal) {
    closeBottomBtn.addEventListener('click', () => modal.close());
  }

  const btnDone = document.getElementById('btnReportDone');
  if (btnDone && modal) {
    btnDone.addEventListener('click', () => {
      modal.close();
      if (sfx && typeof sfx.success === 'function') sfx.success();
      if (showToast) showToast('✓ Day Report closed.', 'info');
    });
  }

  const btnCancel = document.getElementById('drReportCancelBtn');
  if (btnCancel && modal) {
    btnCancel.addEventListener('click', () => modal.close());
  }

  const btnUndo = document.getElementById('drReportUndoBtn');
  if (btnUndo && modal) {
    btnUndo.addEventListener('click', () => {
      if (typeof onUndo === 'function') {
        onUndo();
        // Refresh Day Report modal preview with updated state
        const currentState = getState();
        const data = getDayReportData(currentState);
        renderDayReportModalPreview(data, currentState);
      } else {
        modal.close();
      }
    });
  }

  const btnStartNew = document.getElementById('drReportStartNewShiftBtn');
  if (btnStartNew && modal) {
    btnStartNew.addEventListener('click', () => {
      modal.close();
      if (typeof onStartNewShift === 'function') {
        onStartNewShift();
      } else {
        const startShiftModal = document.getElementById('startShiftConfirmModal');
        if (startShiftModal) {
          startShiftModal.showModal();
        }
      }
    });
  }

  if (printBtn) {
    printBtn.addEventListener('click', () => {
      const currentState = getState();
      const data = getDayReportData(currentState);
      printDayReport(data, sfx);
    });
  }
}
