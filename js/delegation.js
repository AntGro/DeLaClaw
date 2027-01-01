// Delegation for CSP-safe event handling — Phase 1 + Phase 2 unified
// 4 document-level listeners (click, change, input, keydown)
(function () {
  var _searchTimers = {};
  function getActionEl(target) {
    if (!target) return null;
    if (target.dataset && target.dataset.action) return target;
    return target.closest ? target.closest('[data-action]') : null;
  }
  function getId(el) {
    return el.dataset.id || el.dataset.todoId || el.dataset.habitId || el.dataset.listId || el.dataset.vestId || el.dataset.deck || el.dataset.groupId || el.dataset.itemId || el.dataset.folderId || '';
  }
  function getCat(el) {
    return el.dataset.category || el.dataset.cat || '';
  }
  // Reveal/hide a section's collapsed chips row (sections with at
  // most one child) so its lone chip can be grabbed. Only one row is
  // open at a time; any chip drag clears the open state on finish.
  function toggleSectionChipsReveal(headerEl) {
    var block = headerEl.closest ? headerEl.closest('.section-block') : null;
    if (!block) return;
    var row = block.querySelector('.section-chips-collapsed');
    if (!row) return;
    var opening = !row.classList.contains('section-chips-open');
    document.querySelectorAll('.section-chips-open').forEach(function (r) { r.classList.remove('section-chips-open'); });
    if (opening) row.classList.add('section-chips-open');
  }
  function callWindow(fnName, args) {
    var fn = window[fnName];
    if (typeof fn === 'function') {
      try { fn.apply(null, args); } catch (err) { console.error('delegation call failed', fnName, err); }
      return true;
    }
    return false;
  }

  // ── Read-only mode (Drive auth lost, cached data viewable) ──
  // state is exposed by state.js as window.__dlc. In read-only mode only
  // navigation / viewing actions are allowed through; every mutation is
  // blocked here, and independently at the adapter layer.
  function isReadOnly() {
    return !!(window.__dlc && window.__dlc.readOnlyMode);
  }
  function notifyReadOnly() {
    if (window.notifyReadOnly) window.notifyReadOnly();
  }
  var READ_ONLY_ALLOWED = {
    'switch-view': 1, 'set-todo-filter': 1, 'set-habit-filter': 1,
    'set-flashcard-filter': 1, 'sort-todos': 1, 'sort-habits': 1,
    'sort-flashcards': 1, 'sort-lists': 1, 'toggle-search': 1,
    'clear-search': 1, 'switch-settings-pane': 1, 'toggle-theme': 1, 'export-backup': 1, 'copy-backup': 1,
    'navigate-to-category': 1, 'toggle-done-todos': 1, 'navigate-to-habit-category': 1,
    'navigate-to-todo-section': 1, 'navigate-to-habit-section': 1, 'navigate-to-list-section': 1,
    'toggle-section-chips': 1, 'open-actions-menu': 1,
    'navigate-to-flash-deck': 1, 'navigate-to-flash-section': 1, 'open-habit-history': 1,
    'copy-item-link': 1, 'copy-item-content': 1, 'export-list-json-copy': 1, 'export-list-json-download': 1,
    'show-todo-general-card': 1, 'calendar-prev': 1, 'calendar-next': 1, 'calendar-today': 1,
    'welcome-cal-nav': 1, 'welcome-cal-today': 1,
    'toggle-calendar-filter': 1, 'open-welcome-birthday': 1, 'set-calendar-view': 1,
    'open-calendar-picker': 1, 'pick-calendar-month': 1, 'pick-calendar-year': 1,
    'open-calendar-day': 1, 'calendar-day-nav': 1, 'toggle-calendar-add': 1, 'navigate-to-list': 1,
    'sharing-copy-code': 1, 'sharing-copy-link': 1, 'sharing-copy-member-code': 1,
    'sharing-copy-member-link': 1, 'sharing-copy-code-value': 1, 'sharing-copy-link-value': 1,
    'groups-select': 1, 'groups-back': 1, 'groups-open-shared-item': 1, 'groups-subview': 1, 'groups-messages-jump': 1, 'groups-message-seen': 1, 'groups-message-quote-jump': 1, 'welcome-open-habit-history': 1,
    'groups-announce-subview': 1, 'games-switch': 1, 'groups-tip-step': 1, 'groups-tip-goto': 1,
    'group-games-switch': 1,
    'scroll-to-welcome-bucket': 1, 'go-to-practice': 1, 'go-to-revise': 1,
    'expand-meta': 1, 'privacy-reveal': 1, 'collapse-meta': 1, 'dismiss-schema-banner': 1,
    'end-practice': 1, 'end-text-practice': 1, 'overlay-close-settings': 1,
    // Study sessions run in read-only mode: the session itself is
    // view-only interaction, and rateCard / submitTextReview skip their
    // FSRS persistence while readOnlyMode is on — ratings are never
    // written or applied to the in-memory schedule.
    'start-practice': 1, 'toggle-card': 1, 'rate-card': 1, 'continue-free-practice': 1,
    'start-text-practice': 1, 'start-text-practice-for-text': 1, 'start-text-practice-all-chunks': 1, 'handle-line-click': 1,
    'submit-text-review': 1, 'submit-all-chunks-review': 1, 'stop-all-chunks-review': 1, 'continue-text-same-text': 1,
    'toggle-chunk-summary-stats': 1, 'revise-from-chunk': 1, 'tr-speak-line': 1, 'tr-speak-line-at': 1,
    'tr-asr-pause': 1, 'tr-asr-stop': 1, 'tr-asr-cancel': 1, 'tr-asr-restart': 1,
    'tr-audio-start': 1, 'tr-audio-pause': 1, 'tr-audio-skip': 1, 'tr-audio-stop': 1, 'tr-audio-rate': 1, 'tr-audio-engine': 1, 'tr-audio-my-lines': 1, 'tr-audio-voice-menu': 1,
    'tr-audio-bar-expand': 1, 'tr-audio-bar-collapse': 1,
    'open-chunk-panel': 1, 'show-chunk-stats': 1, 'back-to-chunk-panel': 1, 'toggle-chunk-bar': 1, 'revise-chunk': 1,
    // A PAO export only reads the grid, like export-backup; editing a
    // cell and importing stay blocked in read-only.
    'open-pao-export': 1, 'copy-pao-export': 1, 'download-pao-export': 1,
    // PAO training runs read-only like the other study sessions: the
    // overlay works, reflex ratings and long-number pulls are skipped.
    'open-pao-training': 1, 'open-pao-training-entry': 1, 'go-to-pao-training': 1, 'pao-train-mode': 1, 'pao-train-menu': 1,
    'pao-reflex-reveal': 1, 'pao-reflex-rate': 1, 'pao-encode-done': 1,
    'pao-decode-check': 1, 'pao-decode-next': 1, 'pao-long-done': 1,
    'pao-recall-submit': 1, 'pao-decode-input': 1, 'pao-recall-input': 1
  };
  function readOnlyAllows(action) {
    if (action.indexOf('close-') === 0) return true; // closing a modal/view is always safe
    return !!READ_ONLY_ALLOWED[action];
  }

  function handleClick(e) {
    var el = getActionEl(e.target);
    if (!el) return;
    var action = el.dataset.action;
    if (!action) return;
    if (el.dataset.overlayClose !== undefined && e.target !== el) {
      if (action && action.indexOf('close-') === 0) return;
    }
    if (action === 'overlay-close-settings' && e.target !== el) return;
    if (action === 'close-modal' && el.dataset.modalId) {
      var m = document.getElementById(el.dataset.modalId);
      if (m) m.remove();
      return;
    }
    if (action === 'select-all-on-click') {
      if (el.select) el.select();
      return;
    }
    if (isReadOnly() && !readOnlyAllows(action)) { notifyReadOnly(); return; }
    switch (action) {
      case 'switch-view': if (el.dataset.view) callWindow('switchView', [el.dataset.view]); break;
      case 'set-todo-filter': callWindow('setTodoFilter', [el.dataset.filter]); break;
      case 'set-habit-filter': callWindow('setHabitFilter', [el.dataset.filter]); break;
      case 'set-flashcard-filter': callWindow('setFlashcardFilter', [el.dataset.filter]); break;
      case 'sort-todos': callWindow('renderTodos', []); break;
      case 'sort-habits': callWindow('renderHabits', []); break;
      case 'sort-flashcards': callWindow('renderFlashcards', []); break;
      case 'sort-lists': callWindow('renderLists', []); break;
      case 'handle-model-change': callWindow('handleModelChange', []); break;
      case 'open-add-category': callWindow('openAddCategoryModal', []); break;
      case 'open-add-habit': callWindow('openAddHabitModal', []); break;
      case 'share-habit-from-add': callWindow('shareHabitFromAdd', [el]); break;
      case 'share-existing-habit': callWindow('shareExistingHabit', [getId(el), el]); break;
      case 'bulk-share-habit-category': callWindow('bulkShareHabitCategory', [el.dataset.category, el]); break;
      case 'unshare-habit': callWindow('unshareHabit', [getId(el), el]); break;
      case 'copy-habit-to-personal': callWindow('copyHabitToPersonal', [getId(el), el]); break;
      case 'open-add-habit-category': callWindow('openAddHabitCategoryModal', []); break;
      case 'open-add-birthday': callWindow('closeCalendarAddMenu', []); callWindow('openAddBirthdayModal', [el.dataset.date]); break;
      case 'open-add-flash-deck': callWindow('openAddFlashDeckModal', []); break;
      case 'open-add-list': callWindow('openAddListModal', []); break;
      case 'open-import': callWindow('openImportModal', []); break;
      case 'open-todo-import': callWindow('openTodoImportModal', []); break;
      case 'open-habit-import': callWindow('openHabitImportModal', []); break;
      case 'start-practice': callWindow('startPractice', [el.dataset.deck || el.dataset.scope || '__all', el]); break;
      case 'start-text-practice': callWindow('startTextPractice', [el.dataset.deck || el.dataset.scope || '__all', el]); break;
      case 'toggle-search': callWindow('toggleSearch', [el]); break;
      case 'clear-search': callWindow('clearPageSearch', [el]); break;
      case 'close-edit-category': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditCategoryModal', []); break;
      case 'save-edit-category': callWindow('saveEditCategory', []); break;
      case 'close-confirm-action': callWindow('closeConfirmAction', []); break;
      case 'execute-confirm-action': callWindow('executeConfirmAction', []); break;
      case 'close-settings': callWindow('closeSettings', []); break;
      case 'overlay-close-settings': callWindow('closeSettings', []); break;
      case 'switch-settings-pane': if (el.dataset.pane) callWindow('switchSettingsPane', [el.dataset.pane]); break;
      case 'toggle-theme': callWindow('toggleTheme', []); break;
      case 'export-backup': callWindow('exportBackup', []); break;
      case 'export-to-drive': callWindow('exportToGoogleDrive', []); break;
      case 'copy-backup': callWindow('copyBackup', []); break;
      case 'import-backup': callWindow('importBackup', []); break;
      case 'import-backup-paste': callWindow('openPasteBackupModal', []); break;
      case 'close-paste-backup-modal': callWindow('closePasteBackupModal', []); break;
      case 'confirm-paste-backup': callWindow('confirmPasteBackup', []); break;
      case 'show-todo-general-card': callWindow('showTodoGeneralCard', []); break;
      case 'navigate-to-category': callWindow('navigateToCategory', [getCat(el)]); break;
      case 'navigate-to-todo-section': callWindow('navigateToTodoSection', [getCat(el)]); break;
      // Only a click on the header itself — not on its title, stats
      // or buttons (those are children with their own behaviour).
      case 'toggle-section-chips': if (e.target === el) toggleSectionChipsReveal(el); break;
      case 'open-actions-menu': callWindow('openActionsMenu', [el]); break;
      case 'open-add-category-in-section': callWindow('openAddCategoryInSection', [getCat(el)]); break;
      case 'delete-section': callWindow('deleteSection', [getCat(el)]); break;
      case 'delete-category': callWindow('deleteCategory', [getCat(el)]); break;
      case 'delete-all-done': e.stopPropagation(); callWindow('deleteAllDoneTodos', [getCat(el)]); break;
      case 'toggle-done-todos': callWindow('toggleDoneTodos', [el.dataset.catId || getCat(el)]); break;
      case 'open-edit-category-modal': callWindow('openEditCategoryModal', [getCat(el)]); break;
      case 'open-quick-add-priority-picker': callWindow('openQuickAddPriorityPicker', [el, e]); break;
      case 'open-quick-add-deadline-picker': callWindow('openQuickAddDeadlinePicker', [el, e]); break;
      case 'add-todo-to-category': break; // textarea only — creation handled on Enter keydown, not click
      case 'add-todo-from-add-row': { var inp = el.closest('.todo-cat-add')?.querySelector('.todo-cat-input'); if (inp) callWindow('addTodoToCategory', [inp]); } break;
      case 'share-todo-from-add': callWindow('shareTodoFromAdd', [el]); break;
      case 'toggle-todo-add-position': callWindow('toggleTodoAddPosition', [getCat(el), el]); break;
      case 'share-existing-todo': callWindow('shareExistingTodo', [getId(el), el]); break;
      case 'bulk-share-todo-category': callWindow('bulkShareTodoCategory', [el.dataset.category, el]); break;
      case 'unshare-todo': callWindow('unshareTodo', [getId(el), el]); break;
      case 'copy-todo-to-personal': callWindow('copyTodoToPersonal', [getId(el), el]); break;
      case 'open-priority-picker': callWindow('openPriorityPicker', [getId(el), e, el]); break;
      case 'toggle-todo': { var done = el.dataset.done === 'true'; callWindow('toggleTodo', [getId(el) || el.dataset.todoId, done, el]); } break;
      case 'open-snooze-modal': callWindow('openSnoozeModal', [getId(el)]); break;
      case 'unsnooze-todo': callWindow('unsnoozeTodo', [getId(el), el]); break;
      case 'open-habit-snooze-modal': callWindow('openHabitSnoozeModal', [getId(el)]); break;
      case 'unsnooze-habit': callWindow('unsnoozeHabit', [getId(el), el]); break;
      case 'habit-snooze-for': callWindow('habitSnoozeFor', [parseInt(el.dataset.amount||'0',10), el.dataset.unit]); break;
      case 'close-habit-snooze-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeHabitSnoozeModal', []); break;
      case 'submit-habit-snooze': callWindow('submitHabitSnooze', []); break;
      case 'edit-todo-inline': callWindow('editTodoInline', [getId(el)]); break;
      case 'delete-todo': callWindow('deleteTodo', [getId(el)]); break;
      case 'set-todo-priority': callWindow('setTodoPriority', [getId(el), el.dataset.priority]); break;
      case 'set-quick-add-priority': callWindow('setQuickAddPriority', [el, el.dataset.priority]); break;
      case 'snooze-for': callWindow('snoozeFor', [parseInt(el.dataset.amount||'0',10), el.dataset.unit]); break;
      case 'close-snooze-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeSnoozeModal', []); break;
      case 'submit-snooze': callWindow('submitSnooze', []); break;
      case 'save-new-category': callWindow('saveNewCategory', []); break;
      case 'close-add-category-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddCategoryModal', []); break;
      case 'open-add-habit-modal': callWindow('openAddHabitModal', []); break;
      case 'navigate-to-habit-category': callWindow('navigateToHabitCategory', [getCat(el)]); break;
      case 'navigate-to-habit-section': callWindow('navigateToHabitSection', [getCat(el)]); break;
      case 'open-add-habit-category-in-section': callWindow('openAddHabitCategoryInSection', [getCat(el)]); break;
      case 'delete-habit-section': callWindow('deleteHabitSection', [getCat(el)]); break;
      case 'delete-habit-category': callWindow('deleteHabitCategory', [getCat(el)]); break;
      case 'open-edit-habit-category-modal': callWindow('openEditHabitCategoryModal', [getCat(el)]); break;
      case 'add-habit-from-input': { if (!(el.matches && el.matches('input, textarea'))) { var hInp = el.closest('.todo-cat-add, .welcome-quick-add')?.querySelector('.habit-add-input, .todo-cat-input'); if (hInp) callWindow('addHabitFromInput', [hInp]); } } break;
      case 'promote-habit': callWindow('promoteHabit', [getId(el)||el.dataset.habitId]); break;
      case 'mark-habit-done': callWindow('markHabitDone', [el.dataset.habitId||getId(el), el]); break;
      case 'open-habit-history': callWindow('openHabitHistory', [el.dataset.habitId||getId(el)]); break;
      case 'open-edit-habit-modal': callWindow('openEditHabitModal', [el.dataset.habitId||getId(el)]); break;
      case 'delete-habit': callWindow('deleteHabit', [el.dataset.habitId||getId(el)]); break;
      case 'edit-habit-last-done': callWindow('editHabitLastDone', [el.dataset.habitId||getId(el), e, el]); break;
      case 'edit-habit-inline': callWindow('editHabitInline', [el.dataset.habitId||getId(el)]); break;
      case 'close-add-habit-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddHabitModal', []); break;
      case 'save-new-habit': callWindow('saveNewHabit', []); break;
      case 'close-edit-habit-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditHabitModal', []); break;
      case 'save-edit-habit': callWindow('saveEditHabit', []); break;
      case 'close-habit-history-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeHabitHistoryModal', []); break;
      case 'close-add-habit-category-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddHabitCategoryModal', []); break;
      case 'save-new-habit-category': callWindow('saveNewHabitCategory', []); break;
      case 'close-edit-habit-category-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditHabitCategoryModal', []); break;
      case 'save-edit-habit-category': callWindow('saveEditHabitCategory', []); break;
      case 'edit-habit-completion': callWindow('editHabitCompletion', [el.dataset.id||getId(el), el]); break;
      case 'delete-habit-completion': callWindow('deleteHabitCompletion', [el.dataset.id||getId(el)]); break;
      case 'save-habit-completion': callWindow('saveHabitCompletion', [el.dataset.id||getId(el)]); break;
      case 'cancel-edit-completion': callWindow('cancelEditCompletion', [el.dataset.id||getId(el)]); break;
      case 'navigate-to-flash-deck': callWindow('navigateToFlashDeck', [el.dataset.deck||getId(el)]); break;
      case 'navigate-to-flash-section': callWindow('navigateToFlashSection', [el.dataset.deck||getId(el)]); break;
      case 'open-add-flash-deck-in-section': callWindow('openAddFlashDeckModal', [el.dataset.deck||getId(el)]); break;
      case 'delete-flash-section': callWindow('deleteFlashSection', [el.dataset.deck||getId(el)]); break;
      case 'close-delete-flash-section-modal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeDeleteFlashSectionModal', []); break;
      case 'delete-flash-section-move-up': callWindow('deleteFlashSectionMoveUp', []); break;
      case 'delete-flash-section-subtree': callWindow('deleteFlashSectionSubtree', []); break;
      case 'quick-add-draft': callWindow('quickAddDraft', []); break;
      case 'accept-proposal': callWindow('acceptProposal', [getId(el)]); break;
      case 'edit-proposal': callWindow('editProposal', [getId(el)]); break;
      case 'toggle-feedback-input': callWindow('toggleFeedbackInput', [getId(el)]); break;
      case 'reject-proposal': callWindow('rejectProposal', [getId(el)]); break;
      case 'submit-feedback': callWindow('submitFeedback', [getId(el)]); break;
      case 'request-proposal': callWindow('requestProposal', [getId(el)]); break;
      case 'start-inline-edit-draft': callWindow('startInlineEditDraftById', [getId(el)]); break;
      case 'delete-draft': callWindow('deleteDraft', [getId(el)]); break;
      case 'prompt-flash-shortname': callWindow('openEditDeckModal', [el.dataset.deck||getId(el)]); break;
      case 'open-add-flashcard': callWindow('openAddFlashcardModal', [el.dataset.deck||getId(el)]); break;
      case 'delete-deck': callWindow('deleteDeck', [el.dataset.deck||getId(el)]); break;
      case 'start-text-practice': callWindow('startTextPractice', [el.dataset.scope||el.dataset.deck||'__all', el]); break;
      case 'open-add-text': callWindow('openAddTextModal', [el.dataset.deck||getId(el)]); break;
      case 'open-edit-flashcard': callWindow('openEditFlashcardModal', [getId(el)]); break;
      case 'delete-flashcard': callWindow('deleteFlashcard', [getId(el)]); break;
      case 'close-add-draft': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddDraftModal', []); break;
      case 'save-new-draft': callWindow('saveNewDraft', []); break;
      case 'close-edit-proposal': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditProposalModal', []); break;
      case 'save-edited-proposal': callWindow('saveEditedProposal', [getId(el)]); break;
      case 'close-add-flashcard': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddFlashcardModal', []); break;
      case 'save-new-flashcard': callWindow('saveNewFlashcard', []); break;
      case 'close-edit-flashcard': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditFlashcardModal', []); break;
      case 'save-edit-flashcard': callWindow('saveEditFlashcard', []); break;
      case 'close-add-flash-deck': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddFlashDeckModal', []); break;
      case 'select-deck-type': callWindow('selectDeckType', [el.dataset.type]); break;
      case 'save-new-flash-deck': callWindow('saveNewFlashDeck', []); break;
      case 'close-edit-deck': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditDeckModal', []); break;
      case 'save-edit-deck': callWindow('saveEditDeck', []); break;
      case 'open-pao-entry': callWindow('openPaoEntryModal', [el.dataset.deck, parseInt(el.dataset.number || '0', 10)]); break;
      case 'close-pao-entry': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closePaoEntryModal', []); break;
      case 'save-pao-entry': callWindow('savePaoEntry', []); break;
      case 'clear-pao-entry': callWindow('clearPaoEntry', []); break;
      case 'open-pao-import': callWindow('openPaoImportModal', [el.dataset.deck]); break;
      case 'close-pao-import': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closePaoImportModal', []); break;
      case 'preview-pao-import': callWindow('previewPaoImport', []); break;
      case 'apply-pao-import': callWindow('applyPaoImport', []); break;
      case 'open-pao-export': callWindow('openPaoExportModal', [el.dataset.deck]); break;
      case 'close-pao-export': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closePaoExportModal', []); break;
      case 'copy-pao-export': callWindow('copyPaoExport', []); break;
      case 'download-pao-export': callWindow('downloadPaoExport', []); break;
      case 'open-pao-training': callWindow('openPaoTraining', [el.dataset.deck]); break;
      case 'open-pao-training-entry': callWindow('openPaoTrainingEntry', [el.dataset.scope || '__all', el]); break;
      case 'close-pao-training': callWindow('closePaoTraining', []); break;
      case 'pao-train-menu': callWindow('paoTrainMenu', []); break;
      case 'pao-train-mode': callWindow('paoTrainMode', [el.dataset.mode, el.dataset.digits]); break;
      case 'pao-reflex-reveal': callWindow('paoReflexReveal', []); break;
      case 'pao-reflex-rate': callWindow('paoReflexRate', [el.dataset.rating]); break;
      case 'pao-encode-done': callWindow('paoEncodeDone', []); break;
      case 'pao-decode-check': callWindow('paoDecodeCheck', []); break;
      case 'pao-decode-next': callWindow('paoDecodeNext', []); break;
      case 'pao-long-done': callWindow('paoLongDone', []); break;
      case 'pao-recall-submit': callWindow('paoRecallSubmit', []); break;
      case 'end-practice': callWindow('endPractice', []); break;
      case 'toggle-card': callWindow('toggleCard', []); break;
      case 'rate-card': callWindow('rateCard', [el.dataset.rating]); break;
      case 'start-text-practice-for-text': callWindow('startTextPracticeForText', [getId(el)]); break;
      case 'start-text-practice-all-chunks': callWindow('startTextPracticeAllChunks', [getId(el)]); break;
      case 'open-edit-text': callWindow('openEditTextModal', [getId(el)]); break;
      case 'delete-text': callWindow('deleteText', [getId(el)]); break;
      case 'open-chunk-panel': callWindow('openChunkPanel', [el.dataset.textId, parseInt(el.dataset.chunkIndex || '0', 10), el]); break;
      case 'show-chunk-stats': callWindow('showChunkStats', [el.dataset.textId, parseInt(el.dataset.chunkIndex || '0', 10)]); break;
      case 'back-to-chunk-panel': callWindow('backToChunkPanel', [el.dataset.textId, parseInt(el.dataset.chunkIndex || '0', 10)]); break;
      case 'close-chunk-panel': callWindow('closeChunkPanel', []); break;
      case 'toggle-chunk-bar': callWindow('toggleChunkBar', [el.dataset.textId, el]); break;
      case 'revise-chunk': callWindow('reviseChunk', [el.dataset.textId, parseInt(el.dataset.chunkIndex || '0', 10)]); break;
      case 'open-edit-chunk': callWindow('openEditChunkModal', [el.dataset.textId, parseInt(el.dataset.chunkIndex || '0', 10)]); break;
      case 'close-edit-chunk': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditChunkModal', []); break;
      case 'save-edit-chunk': callWindow('saveEditChunk', [el.dataset.textId, parseInt(el.dataset.chunkIndex || '0', 10)]); break;
      case 'close-add-text': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddTextModal', []); break;
      case 'save-new-text': callWindow('saveNewText', []); break;
      case 'close-edit-text': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditTextModal', []); break;
      case 'save-edit-text': callWindow('saveEditText', []); break;
      case 'end-text-practice': callWindow('endTextPractice', []); break;
      case 'handle-line-click': if (window.handleLineClick) window.handleLineClick(el); else { var idx = el.dataset.lineIdx || el.dataset.line || el.dataset.index; callWindow('handleLineClick', [parseInt(idx||'0',10)]); } break;
      case 'submit-text-review': callWindow('submitTextReview', [getId(el), parseInt(el.dataset.lines || '0', 10)]); break;
      case 'tr-speak-line': callWindow('toggleSpeakLine', [el]); break;
      case 'tr-speak-line-at': callWindow('toggleSpeakLineAt', [el]); break;
      case 'tr-asr-pause': callWindow('asrPauseToggle', [el]); break;
      case 'tr-asr-stop': callWindow('asrStop', [el]); break;
      case 'tr-asr-cancel': callWindow('asrCancel', [el]); break;
      case 'tr-asr-restart': callWindow('asrRestart', [el]); break;
      case 'tr-audio-start': callWindow('startAudioRun', [el]); break;
      case 'tr-audio-pause': callWindow('audioRunPauseToggle', [el]); break;
      case 'tr-audio-skip': callWindow('audioRunSkip', [el]); break;
      case 'tr-audio-stop': callWindow('audioRunStop', [el]); break;
      case 'tr-audio-rate': callWindow('audioRunSetRate', [el]); break;
      case 'tr-audio-engine': callWindow('audioRunSetEngine', [el]); break;
      case 'tr-audio-voice-menu': callWindow('audioVoiceMenuToggle', []); break;
      case 'tr-audio-my-lines': callWindow('audioRunSetMyLines', [el]); break;
      case 'tr-audio-bar-expand': callWindow('audioBarExpand', []); break;
      case 'tr-audio-bar-collapse': callWindow('audioBarCollapse', []); break;
      case 'submit-all-chunks-review': callWindow('submitAllChunksReview', []); break;
      case 'stop-all-chunks-review': callWindow('stopAllChunksReview', []); break;
      case 'toggle-chunk-summary-stats': callWindow('toggleChunkSummaryStats', [el]); break;
      case 'revise-from-chunk': callWindow('reviseFromChunk', [el.dataset.textId, parseInt(el.dataset.chunkIndex || '0', 10)]); break;
      case 'continue-text-same-text': callWindow('continueTextSameText', []); break;
      case 'continue-free-practice': callWindow('continueFreePractice', []); break;
      case 'copy-item-link': callWindow('copyItemLink', [el.dataset.linkType, getId(el), el]); break;
      case 'copy-item-content': callWindow('copyItemContent', [el.dataset.contentType, getId(el), el]); break;
      case 'open-add-birthday': callWindow('closeCalendarAddMenu', []); callWindow('openAddBirthdayModal', [el.dataset.date]); break;
      case 'handle-avatar-click': callWindow('handleAvatarClick', [getId(el)]); break;
      case 'calendar-prev': callWindow('calendarNav', [-1]); break;
      case 'calendar-next': callWindow('calendarNav', [1]); break;
      case 'calendar-today': callWindow('calendarToday', []); break;
      case 'welcome-cal-nav': callWindow('welcomeCalNav', [parseInt(el.dataset.delta, 10) || 0]); break;
      case 'welcome-cal-today': callWindow('welcomeCalToday', []); break;
      case 'toggle-calendar-filter': callWindow('toggleCalendarFilter', [el.dataset.filter]); break;
      case 'open-welcome-birthday': callWindow('openCalendarDate', [el.dataset.date]); break;
      case 'set-calendar-view': callWindow('closeCalendarAddMenu', []); callWindow('setCalendarView', [el.dataset.view, el.dataset]); break;
      case 'open-calendar-picker': callWindow('openCalendarPicker', [el.dataset.picker, el]); break;
      case 'pick-calendar-month': callWindow('pickCalendarMonth', [el.dataset.month]); break;
      case 'pick-calendar-year': callWindow('pickCalendarYear', [el.dataset.year]); break;
      case 'open-calendar-day': callWindow('openCalendarDay', [el.dataset.date]); break;
      case 'close-calendar-day': callWindow('closeCalendarDay', []); break;
      case 'calendar-day-nav': callWindow('calendarDayNav', [el.dataset.dir]); break;
      case 'calendar-day-jump': callWindow('openDayJumpPicker', []); break;
      case 'toggle-calendar-add': callWindow('toggleCalendarAddMenu', [el]); break;
      case 'edit-birthday-avatar': callWindow('handleAvatarClick', [el.dataset.id]); break;
      case 'calendar-birthday-edit': callWindow('openEditBirthdayModal', [el.dataset.id]); break;
      case 'calendar-event-edit': callWindow('openEditEventModal', [el.dataset.id]); break;
      case 'calendar-toggle-todo': {
        var ctDone = el.dataset.done === 'true';
        var ctDate = el.dataset.date;
        Promise.resolve(window.toggleTodo ? window.toggleTodo(el.dataset.todoId, ctDone, el) : null)
          .catch(function(){}).then(function() {
            if (window.renderCalendar) window.renderCalendar();
            if (window.renderCalendarDayPanel) window.renderCalendarDayPanel(ctDate);
          });
        break;
      }
      case 'calendar-edit-row': {
        const row = el.closest('.cal-row');
        if (row) callWindow('editCalendarRowInline', [row, el.dataset.calType, el.dataset.calId]);
        break;
      }
      case 'calendar-habit-done': {
        var chDate = el.dataset.date;
        Promise.resolve(window.markHabitDone ? window.markHabitDone(el.dataset.habitId, el) : null)
          .catch(function(){}).then(function() {
            if (window.renderCalendar) window.renderCalendar();
            if (window.renderCalendarDayPanel) window.renderCalendarDayPanel(chDate);
          });
        break;
      }
      case 'open-edit-birthday': callWindow('openEditBirthdayModal', [getId(el)]); break;
      case 'delete-birthday': callWindow('deleteBirthday', [getId(el)]); break;
      case 'open-add-event': callWindow('closeCalendarAddMenu', []); callWindow('openAddEventModal', [el.dataset.date]); break;
      case 'open-edit-event': callWindow('openEditEventModal', [getId(el)]); break;
      case 'delete-event': callWindow('deleteEvent', [getId(el)]); break;
      case 'close-add-event': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddEventModal', []); break;
      case 'save-new-event': callWindow('saveNewEvent', []); break;
      case 'close-edit-event': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditEventModal', []); break;
      case 'save-edit-event': callWindow('saveEditEvent', []); break;
      case 'share-event': callWindow('shareEvent', [getId(el), el]); break;
      case 'unshare-event': callWindow('unshareEvent', [getId(el), el]); break;
      case 'copy-event-to-personal': callWindow('copyEventToPersonal', [getId(el), el]); break;
      case 'event-set-mode': callWindow('setEventMode', [el.dataset.prefix, el.dataset.mode]); break;
      case 'pick-new-birthday-avatar': callWindow('pickNewBirthdayAvatar', []); break;
      case 'clear-new-birthday-avatar': callWindow('clearNewBirthdayAvatar', []); break;
      case 'close-add-birthday': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddBirthdayModal', []); break;
      case 'save-new-birthday': callWindow('saveNewBirthday', []); break;
      case 'close-edit-birthday': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditBirthdayModal', []); break;
      case 'save-edit-birthday': callWindow('saveEditBirthday', []); break;
      case 'remove-avatar': callWindow('removeAvatar', [getId(el)]); break;
      case 'pick-avatar-file': callWindow('pickAvatarFile', [getId(el)]); break;
      case 'close-avatar-preview': callWindow('closeAvatarPreviewModal', []); break;
      case 'open-add-list': callWindow('openAddListModal', []); break;
      case 'navigate-to-list': callWindow('navigateToList', [el.dataset.listId||el.dataset.id||getId(el)]); break;
      case 'navigate-to-list-section': callWindow('navigateToListSection', [el.dataset.listId||el.dataset.id||getId(el)]); break;
      case 'open-add-list-in-section': callWindow('openAddListInSection', [el.dataset.listId||el.dataset.id||getId(el)]); break;
      case 'delete-list-section': callWindow('deleteListSection', [el.dataset.listId||el.dataset.id||getId(el)]); break;
      case 'open-edit-list': callWindow('openEditListModal', [getId(el)]); break;
      case 'delete-list': callWindow('deleteList', [getId(el)]); break;
      case 'toggle-list-add-position': callWindow('toggleListAddPosition', [getId(el), el]); break;
      case 'export-list-json-copy': callWindow('exportListJsonCopy', [getId(el)]); break;
      case 'export-list-json-download': callWindow('exportListJsonDownload', [getId(el)]); break;
      case 'quick-add-list-item': callWindow('quickAddListItem', [el.dataset.listId||getId(el)]); break;
      case 'toggle-list-item-check': callWindow('toggleListItemCheck', [getId(el), el]); break;
      case 'edit-list-item-inline': callWindow('editListItemInlineFull', [getId(el)]); break;
      case 'delete-list-item': callWindow('deleteListItem', [getId(el)]); break;
      case 'attach-to-list-item': callWindow('attachToListItem', [getId(el), el]); break;
      case 'remove-list-item-attachment': callWindow('removeListItemAttachment', [getId(el), el.dataset.attachmentId, el]); break;
      case 'cancel-list-item-attachment': callWindow('cancelListItemAttachment', [getId(el), el.dataset.pendingId, el]); break;
      case 'retry-list-item-attachment': callWindow('retryListItemAttachment', [getId(el), el.dataset.pendingId, el]); break;
      case 'attach-to-todo': callWindow('attachToTodo', [getId(el), el]); break;
      case 'remove-todo-attachment': callWindow('removeTodoAttachment', [getId(el), el.dataset.attachmentId, el]); break;
      case 'cancel-todo-attachment': callWindow('cancelTodoAttachment', [getId(el), el.dataset.pendingId, el]); break;
      case 'retry-todo-attachment': callWindow('retryTodoAttachment', [getId(el), el.dataset.pendingId, el]); break;
      case 'attach-to-habit': callWindow('attachToHabit', [getId(el), el]); break;
      case 'remove-habit-attachment': callWindow('removeHabitAttachment', [getId(el), el.dataset.attachmentId, el]); break;
      case 'cancel-habit-attachment': callWindow('cancelHabitAttachment', [getId(el), el.dataset.pendingId, el]); break;
      case 'retry-habit-attachment': callWindow('retryHabitAttachment', [getId(el), el.dataset.pendingId, el]); break;
      case 'attach-to-event': callWindow('attachToEvent', [getId(el), el]); break;
      case 'remove-event-attachment': callWindow('removeEventAttachment', [getId(el), el.dataset.attachmentId, el]); break;
      case 'cancel-event-attachment': callWindow('cancelEventAttachment', [getId(el), el.dataset.pendingId, el]); break;
      case 'retry-event-attachment': callWindow('retryEventAttachment', [getId(el), el.dataset.pendingId, el]); break;
      case 'close-add-list': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeAddListModal', []); break;
      case 'save-new-list': callWindow('saveNewList', []); break;
      case 'close-edit-list': if (el.dataset.overlayClose!==undefined && e.target!==el) break; callWindow('closeEditListModal', []); break;
      case 'save-edit-list': callWindow('saveEditList', []); break;
      case 'share-list-item-from-add': callWindow('shareListItemFromAdd', [el, el.dataset.listId||getId(el)]); break;
      case 'share-existing-list-item': callWindow('shareExistingListItem', [getId(el), el]); break;
      case 'bulk-share-list': callWindow('bulkShareList', [getId(el), el]); break;
      case 'unshare-list-item': callWindow('unshareListItem', [getId(el), el]); break;
      case 'copy-list-item-to-personal': callWindow('copyListItemToPersonal', [getId(el), el]); break;

      case 'sharing-copy-code':
      case 'sharing-copy-link': callWindow('sharingCopyCode', [getId(el)||el.dataset.groupId]); break;
      case 'sharing-unjoin-group': callWindow('sharingUnjoinGroup', [el.dataset.groupId||getId(el)]); break;
      case 'sharing-copy-member-code':
      case 'sharing-copy-member-link': callWindow('sharingCopyMemberCode', [el.dataset.groupId, el.dataset.token]); break;
      case 'sharing-remove-member': callWindow('sharingRemoveMember', [el.dataset.groupId, el.dataset.memberId]); break;
      case 'sharing-edit-my-name': callWindow('sharingEditMyName', [el.dataset.groupId, el.dataset.memberId, el.dataset.currentName]); break;
      case 'sharing-invite': callWindow('sharingInvite', [el.dataset.groupId||getId(el), el, null]); break;
      case 'sharing-delete-group': callWindow('sharingDeleteGroup', [el.dataset.groupId||getId(el)]); break;
      case 'sharing-create-group': callWindow('sharingCreateGroup', []); break;
      case 'sharing-create-group-submit': callWindow('sharingCreateGroupSubmit', []); break;
      case 'sharing-copy-code-value':
      case 'sharing-copy-link-value': callWindow('sharingCopyCodeValue', []); break;
      case 'sharing-open-join-code': callWindow('sharingOpenJoinCodeModal', []); break;
      case 'sharing-join-code-submit': callWindow('sharingJoinCodeSubmit', []); break;
      case 'sharing-open-join-picker': callWindow('sharingOpenJoinPicker', [el.dataset.folderId||getId(el)]); break;
      case 'submit-share-popover': callWindow('submitSharePopover', []); break;
      case 'share-popover-open-sharing': callWindow('sharePopoverOpenSharing', []); break;
      case 'sharing-complete-submit': callWindow('sharingCompleteSubmit', [el.dataset.groupId, el.dataset.itemId]); break;
      case 'groups-select': callWindow('selectGroup', [el.dataset.groupId]); break;
      case 'groups-back': callWindow('selectGroup', [null]); break;
      case 'groups-add-menu': callWindow('groupsAddMenu', []); break;
      case 'groups-add-choice': callWindow('groupsAddChoice', [el.dataset.choice]); break;
      case 'groups-open-shared-item': callWindow('groupsOpenSharedItem', [el.dataset.groupId, el.dataset.itemType, el.dataset.sharedId, el]); break;
      case 'groups-subview': callWindow('groupsSubview', [el.dataset.subview]); break;
      case 'groups-announce-subview': callWindow('groupsAnnounceSubview', [el.dataset.subview]); break;
      case 'groups-tip-step': callWindow('groupsTipStep', [el.dataset.dir]); break;
      case 'groups-tip-goto': callWindow('groupsTipGoto', [el.dataset.index]); break;
      case 'games-chess-square': callWindow('gamesChessSquare', [el.dataset.sq]); break;
      case 'games-chess-new': callWindow('gamesChessNew', []); break;
      case 'games-chess-undo': callWindow('gamesChessUndo', []); break;
      case 'games-chess-resign': callWindow('gamesChessResign', []); break;
      case 'games-chess-side': callWindow('gamesChessSide', [el.dataset.side]); break;
      case 'games-chess-level': callWindow('gamesChessLevel', [el.dataset.level]); break;
      case 'games-chess-promote': callWindow('gamesChessPromote', [el.dataset.promo]); break;
      case 'games-chess-promo-cancel': callWindow('gamesChessPromoCancel', []); break;
      case 'group-games-switch': callWindow('groupGamesSwitch', [el.dataset.game]); break;
      case 'group-chess-square': callWindow('groupChessSquare', [el.dataset.sq]); break;
      case 'group-chess-new': callWindow('groupChessNew', []); break;
      case 'group-chess-side': callWindow('groupChessSide', [el.dataset.side]); break;
      case 'group-chess-resign': callWindow('groupChessResign', []); break;
      case 'group-chess-promote': callWindow('groupChessPromote', [el.dataset.promo]); break;
      case 'group-chess-promo-cancel': callWindow('groupChessPromoCancel', []); break;
      case 'group-chess-reset': callWindow('groupChessReset', []); break;
      case 'group-chess-retry': callWindow('groupChessRetry', []); break;
      case 'group-chess-dismiss-failed': callWindow('groupChessDismissFailed', []); break;
      case 'group-bg-point': callWindow('groupBgPoint', [el.dataset.pt]); break;
      case 'group-bg-validate': callWindow('groupBgValidate', []); break;
      case 'group-bg-cancel-turn': callWindow('groupBgCancelTurn', []); break;
      case 'group-bg-roll': callWindow('groupBgRoll', []); break;
      case 'group-bg-auto': callWindow('groupBgAuto', []); break;
      case 'group-bg-auto-stop': callWindow('groupBgAutoStop', []); break;
      case 'group-bg-double': callWindow('groupBgDouble', []); break;
      case 'group-bg-cube-accept': callWindow('groupBgCubeAccept', []); break;
      case 'group-bg-cube-refuse': callWindow('groupBgCubeRefuse', []); break;
      case 'group-bg-resign': callWindow('groupBgResign', []); break;
      case 'group-bg-abandon': callWindow('groupBgAbandon', []); break;
      case 'group-bg-match-length': callWindow('groupBgMatchLength', [el.dataset.length]); break;
      case 'group-bg-match-start': callWindow('groupBgMatchStart', []); break;
      case 'group-bg-next-game': callWindow('groupBgNextGame', []); break;
      case 'group-bg-new-match': callWindow('groupBgNewMatch', []); break;
      case 'group-bg-reset': callWindow('groupBgReset', []); break;
      case 'group-bg-retry': callWindow('groupBgRetry', []); break;
      case 'group-bg-dismiss-failed': callWindow('groupBgDismissFailed', []); break;
      case 'group-tarot-play': callWindow('groupTarotPlay', [el.dataset.card]); break;
      case 'group-tarot-new': callWindow('groupTarotNew', []); break;
      case 'group-tarot-concede': callWindow('groupTarotConcede', []); break;
      case 'group-tarot-reset': callWindow('groupTarotReset', []); break;
      case 'group-tarot-retry': callWindow('groupTarotRetry', []); break;
      case 'group-tarot-dismiss-failed': callWindow('groupTarotDismissFailed', []); break;
      case 'games-switch': callWindow('gamesSwitch', [el.dataset.game]); break;
      case 'games-bg-roll': callWindow('gamesBgRoll', []); break;
      case 'games-bg-point': callWindow('gamesBgPoint', [el.dataset.pt]); break;
      case 'games-bg-undo-turn': callWindow('gamesBgUndoTurn', []); break;
      case 'games-bg-auto': callWindow('gamesBgAuto', []); break;
      case 'games-bg-auto-stop': callWindow('gamesBgAutoStop', []); break;
      case 'games-bg-double': callWindow('gamesBgDouble', []); break;
      case 'games-bg-cube-accept': callWindow('gamesBgCubeResponse', [true]); break;
      case 'games-bg-cube-refuse': callWindow('gamesBgCubeResponse', [false]); break;
      case 'games-bg-new': callWindow('gamesBgNew', []); break;
      case 'games-bg-level': callWindow('gamesBgLevel', [el.dataset.level]); break;
      case 'games-bg-resign': callWindow('gamesBgResign', []); break;
      case 'games-bg-match-length': callWindow('gamesBgMatchLength', [el.dataset.length]); break;
      case 'games-bg-match-start': callWindow('gamesBgMatchStart', []); break;
      case 'games-bg-next-game': callWindow('gamesBgNextGame', []); break;
      case 'games-bg-new-match': callWindow('gamesBgNewMatch', []); break;
      case 'games-bg-abandon': callWindow('gamesBgAbandon', []); break;
      case 'games-tarot-play': callWindow('gamesTarotPlay', [el.dataset.card]); break;
      case 'games-tarot-new': callWindow('gamesTarotNew', []); break;
      case 'games-tarot-level': callWindow('gamesTarotLevel', [el.dataset.level]); break;
      case 'games-tarot-concede': callWindow('gamesTarotConcede', []); break;
      case 'groups-routing-target': callWindow('groupsRoutingTarget', [el]); break;
      case 'groups-message-send': callWindow('groupsMessageSend', [el.dataset.groupId]); break;
      case 'groups-message-reply': callWindow('groupsMessageReply', [el.dataset.groupId, el.dataset.messageId]); break;
      case 'groups-message-reply-cancel': callWindow('groupsMessageReplyCancel', []); break;
      case 'groups-message-quote-jump': callWindow('groupsMessageQuoteJump', [el.dataset.groupId, el.dataset.messageId]); break;
      case 'groups-message-retry': callWindow('groupsMessageRetry', [el.dataset.groupId, el.dataset.messageId, el]); break;
      case 'groups-message-edit': callWindow('groupsMessageEdit', [el.dataset.groupId, el.dataset.messageId]); break;
      case 'groups-message-edit-save': callWindow('groupsMessageEditSave', [el.dataset.groupId, el.dataset.messageId, el]); break;
      case 'groups-message-edit-cancel': callWindow('groupsMessageEditCancel', []); break;
      case 'groups-message-delete': callWindow('groupsMessageDelete', [el.dataset.groupId, el.dataset.messageId]); break;
      case 'groups-messages-jump': callWindow('groupsMessagesJump', []); break;
      case 'groups-message-seen': callWindow('groupsMessageSeen', [el.dataset.groupId]); break;
      case 'open-bucket-picker': callWindow('openBucketPickerField', [el]); break;
      case 'welcome-set-priority': e.stopPropagation(); callWindow('welcomeSetPriority', [el.dataset.todoId||getId(el), el.dataset.priority]); break;
      case 'welcome-open-priority-picker': callWindow('welcomeOpenPriorityPicker', [el.dataset.todoId||getId(el), e, el]); break;
      case 'welcome-toggle-todo': { var wDone = el.dataset.done === 'true'; callWindow('welcomeToggleTodo', [el.dataset.todoId||getId(el), wDone, el]); } break;
      case 'welcome-snooze': callWindow('welcomeSnooze', [el.dataset.todoId||getId(el)]); break;
      case 'welcome-delete-todo': callWindow('welcomeDeleteTodo', [el.dataset.todoId||getId(el)]); break;
      case 'welcome-mark-habit-done': callWindow('welcomeMarkHabitDone', [el.dataset.habitId||getId(el), el]); break;
      case 'welcome-open-habit-history': callWindow('welcomeOpenHabitHistory', [el.dataset.habitId||getId(el)]); break;
      case 'welcome-delete-habit': callWindow('welcomeDeleteHabit', [el.dataset.habitId||getId(el)]); break;
      case 'scroll-to-welcome-bucket': callWindow('scrollToWelcomeBucket', [el.dataset.bucketId||el.dataset.id]); break;
      case 'welcome-add-todo-from-quick': { var wInp = el.closest('.welcome-quick-add')?.querySelector('.todo-cat-input'); if (wInp) callWindow('addTodoToCategory', [wInp]); } break;
      case 'welcome-add-habit-from-quick': { var whInp = el.closest('.welcome-quick-add')?.querySelector('.todo-cat-input'); if (whInp) callWindow('addHabitFromInput', [whInp]); } break;
      case 'go-to-practice': callWindow('goToPractice', []); break;
      case 'go-to-revise': callWindow('goToRevise', []); break;
      case 'go-to-pao-training': callWindow('goToPaoTraining', []); break;
      case 'expand-meta': callWindow('expandMeta', [el.dataset.metaId||el.dataset.id, el.dataset.metaField||el.dataset.field]); break;
      case 'collapse-meta': callWindow('collapseMeta', [el.dataset.metaId||el.dataset.id, el.dataset.metaField||el.dataset.field]); break;
      case 'dismiss-schema-banner': callWindow('dismissSchemaBanner', []); break;
      case 'close-compare-modal': callWindow('closeCompareModal', []); break;
      case 'toggle-cal-sync-habits': callWindow('toggleCalSyncSub', ['habits']); break;
      case 'toggle-cal-sync-todos': callWindow('toggleCalSyncSub', ['todos']); break;
      case 'toggle-cal-sync-birthdays': callWindow('toggleCalSyncSub', ['birthdays']); break;
      case 'toggle-cal-sync-events': callWindow('toggleCalSyncSub', ['events']); break;
      case 'resync-cal-sync': callWindow('resyncCalSync', []); break;
      case 'games-visibility-toggle': callWindow('gamesVisibilityToggle', [el.dataset.toggle]); break;
      case 'privacy-gate-enable': callWindow('privacyGateEnable', [el]); break;
      case 'privacy-gate-disable': callWindow('privacyGateDisable', [el]); break;
      case 'privacy-gate-remove': callWindow('privacyGateRemove', [el]); break;
      default: {
        var camel = action.replace(/-([a-z])/g, function(_,c){ return c.toUpperCase(); });
        if (window[camel] && typeof window[camel] === 'function') {
          var id = getId(el);
          try { if (id) window[camel](id, el); else window[camel](el, e); } catch(_) { try { window[camel](); } catch(__){} }
        }
      } break;
    }
  }
  function handleChange(e) {
    var el = getActionEl(e.target);
    if (!el) return;
    var action = el.dataset.action;
    if (!action) return;
    // Read-only: only re-render sorts and calendar day picking are view-only.
    if (isReadOnly() && ['sort-todos', 'sort-habits', 'sort-flashcards', 'sort-lists', 'pick-calendar-day'].indexOf(action) === -1) return;
    switch (action) {
      case 'sort-todos': callWindow('renderTodos', []); break;
      case 'sort-habits': callWindow('renderHabits', []); break;
      case 'sort-flashcards': callWindow('renderFlashcards', []); break;
      case 'sort-lists': callWindow('renderLists', []); break;
      case 'handle-model-change': callWindow('handleModelChange', []); break;
      case 'pick-calendar-day': callWindow('pickCalendarDay', [el.value]); break;
      case 'groups-tip-seen': callWindow('groupsTipSeenToggle', [el]); break;
      case 'jump-to-calendar-day': callWindow('jumpToCalendarDay', [el.value]); break;
      case 'event-field': callWindow('updateEventSummary', [el.dataset.prefix, el]); break;
      case 'birthday-field': callWindow('updateBirthdaySummary', [el.dataset.prefix]); break;
      case 'pao-import-file': callWindow('paoImportFileChosen', [el]); break;
      default: break;
    }
  }
  function handleInput(e) {
    var el = getActionEl(e.target);
    if (!el) return;
    var action = el.dataset.action;
    if (!action) return;
    // Debounce search inputs 150ms — filterTodos iterates the full DOM on every keystroke
    if (action.indexOf('filter-') === 0) {
      var isClear = e.target.value === '';
      if (isClear) {
        clearTimeout(_searchTimers[action]);
        switch (action) {
          case 'filter-todos': callWindow('filterTodos', [e]); break;
          case 'filter-habits': callWindow('filterHabits', [e]); break;
          case 'filter-flashcards': callWindow('filterFlashcards', [e]); break;
          case 'filter-lists': callWindow('filterLists', [e]); break;
          case 'filter-calendar-search': callWindow('filterCalendarSearch', [e]); break;
          default: break;
        }
        return;
      }
      clearTimeout(_searchTimers[action]);
      var target = e.target;
      _searchTimers[action] = setTimeout(function() {
        // Use latest value at timeout
        var fakeEvt = { target: target };
        switch (action) {
          case 'filter-todos': callWindow('filterTodos', [fakeEvt]); break;
          case 'filter-habits': callWindow('filterHabits', [fakeEvt]); break;
          case 'filter-flashcards': callWindow('filterFlashcards', [fakeEvt]); break;
          case 'filter-lists': callWindow('filterLists', [fakeEvt]); break;
          case 'filter-calendar-search': callWindow('filterCalendarSearch', [fakeEvt]); break;
          default: break;
        }
      }, 150);
      return;
    }
    // PAO digit fields cap and clean themselves per keystroke or paste;
    // training runs read-only, so this must too.
    if (action === 'pao-decode-input' || action === 'pao-recall-input') { callWindow('paoDigitsChanged', [el, e]); return; }
    if (isReadOnly()) return; // non-filter inputs are edit flows (silent: fires per keystroke)
    switch (action) {
      case 'update-scene-preview': callWindow('updateScenePreview', [el]); break;
      case 'pao-import-text': callWindow('paoImportTextChanged', []); break;
      case 'pao-code-field': callWindow('paoCodeFieldChanged', [el]); break;
      case 'event-field': callWindow('updateEventSummary', [el.dataset.prefix, el]); break;
      case 'birthday-field': callWindow('updateBirthdaySummary', [el.dataset.prefix]); break;
      case 'add-todo-to-category': if (window.updateTodoCharCounter) window.updateTodoCharCounter(el); break;
      case 'groups-message-composer': callWindow('groupsMessageComposerInput', [el]); break;
      case 'groups-message-edit-input': callWindow('groupsMessageEditInput', [el]); break;
      default: break;
    }
  }
  function handleKeydown(e) {
    var el = getActionEl(e.target);
    if (!el) return;
    var action = el.dataset.action;
    if (!action) return;
    // Enter checks a decoded scene; a study session, safe read-only.
    if (action === 'pao-decode-input' && e.key === 'Enter') { e.preventDefault(); callWindow('paoDecodeCheck', []); return; }
    // Backspace at a recall scene's start steps back a scene; a study
    // session, safe read-only like the Enter above.
    if (action === 'pao-recall-input' && e.key === 'Backspace') { callWindow('paoDigitsBackspace', [el, e]); return; }
    // Read-only: every keydown-handled action is an add/save flow.
    if (isReadOnly()) {
      if (action.slice(-9) === '-on-enter' || ['add-todo-to-category', 'add-habit-from-input', 'handle-draft-input', 'quick-add-input', 'quick-add-list-item'].indexOf(action) !== -1) notifyReadOnly();
      return;
    }
    if (action === 'groups-message-composer') { callWindow('groupsMessageComposerKeydown', [e, el]); return; }
    if (e.key === 'Enter' && !e.shiftKey) {
      switch (action) {
        case 'save-edit-category-on-enter': e.preventDefault(); callWindow('saveEditCategory', []); break;
        case 'save-new-category-on-enter': e.preventDefault(); callWindow('saveNewCategory', []); break;
        case 'save-new-habit-on-enter': if (e.shiftKey) { setTimeout(function(){ if (window.autoResizeTextarea) window.autoResizeTextarea(el); }, 0); } else { e.preventDefault(); callWindow('saveNewHabit', []); } break;
        case 'save-new-habit-category-on-enter': e.preventDefault(); callWindow('saveNewHabitCategory', []); break;
        case 'save-edit-habit-category-on-enter': e.preventDefault(); callWindow('saveEditHabitCategory', []); break;
        case 'save-new-list-on-enter': e.preventDefault(); callWindow('saveNewList', []); break;
        case 'save-edit-list-on-enter': e.preventDefault(); callWindow('saveEditList', []); break;
        case 'save-new-birthday-on-enter': e.preventDefault(); callWindow('saveNewBirthday', []); break;
        case 'save-new-event-on-enter': e.preventDefault(); callWindow('saveNewEvent', []); break;
        case 'save-edit-event-on-enter': e.preventDefault(); callWindow('saveEditEvent', []); break;
        case 'sharing-invite-on-enter': e.preventDefault(); if (window.sharingInvite) { var gid = el.dataset.groupId||el.dataset.id; window.sharingInvite(gid, null, el); } break;
        case 'sharing-create-group-on-enter': e.preventDefault(); callWindow('sharingCreateGroupSubmit', []); break;
        case 'sharing-join-code-on-enter': if ((e.ctrlKey || e.metaKey) && window.sharingJoinCodeSubmit) { e.preventDefault(); window.sharingJoinCodeSubmit(); } break;
        case 'add-todo-to-category': if (e.shiftKey) { setTimeout(function(){ if (window.autoResizeTextarea) window.autoResizeTextarea(el); }, 0); } else { e.preventDefault(); if (window.addTodoToCategory) window.addTodoToCategory(el); } break;
        case 'add-habit-from-input': if (e.shiftKey) { setTimeout(function(){ if (window.autoResizeTextarea) window.autoResizeTextarea(el); }, 0); } else { e.preventDefault(); if (window.addHabitFromInput) window.addHabitFromInput(el); } break;
        case 'handle-draft-input': e.preventDefault(); if (window.quickAddDraft) window.quickAddDraft(); break;
        case 'quick-add-input': if (e.shiftKey) { setTimeout(function(){ if (window.autoResizeTextarea) window.autoResizeTextarea(el); }, 0); } else { e.preventDefault(); var lid = el.dataset.listId||el.dataset.id; if (lid && window.quickAddListItem) window.quickAddListItem(lid); } break;
        case 'welcome-quick-add-todo-on-enter': e.preventDefault(); if (window.addTodoToCategory) window.addTodoToCategory(el); break;
        case 'welcome-quick-add-habit-on-enter': e.preventDefault(); if (window.addHabitFromInput) window.addHabitFromInput(el); break;
        case 'quick-add-list-item': e.preventDefault(); { var qlid = el.dataset.listId||el.dataset.id; if (qlid && window.quickAddListItem) window.quickAddListItem(qlid); } break;
        default: break;
      }
    }
  }
  document.addEventListener('click', handleClick, false);
  document.addEventListener('change', handleChange, false);
  document.addEventListener('input', handleInput, false);
  document.addEventListener('keydown', handleKeydown, false);
  window.__delegationStats = { listeners: 4, phase2: true };
})();
