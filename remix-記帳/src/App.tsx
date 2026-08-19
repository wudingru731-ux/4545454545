import React, { useState, useEffect, useCallback, useRef } from 'react';
import { User } from 'firebase/auth';
import {
  Transaction,
  Account,
  Budget,
  GoogleSheetFile,
  SyncStatus,
} from './types';
import {
  initAuth,
  googleSignIn,
  logout,
  getAccessToken,
  setAccessToken,
} from './services/firebaseAuth';
import {
  subscribeUserFinancials,
  syncFinancialsToCloud,
  fetchUserFinancials,
} from './services/firestoreSync';
import {
  readTransactionsFromSheet,
  appendTransactionToSheet,
  batchSyncTransactionsToSheet,
} from './services/googleSheets';
import {
  loadStoredTransactions,
  saveStoredTransactions,
  loadStoredAccounts,
  saveStoredAccounts,
  loadStoredBudget,
  saveStoredBudget,
  getActiveSheetId,
  setActiveSheetId,
  resetAllToZero,
  checkAndPerformFirstLoginReset,
} from './services/storage';

import { Navbar } from './components/Navbar';
import { MobileBottomNav } from './components/MobileBottomNav';
import { OverviewCards } from './components/OverviewCards';
import { TransactionList } from './components/TransactionList';
import { AnalyticsView } from './components/AnalyticsView';
import { AccountsView } from './components/AccountsView';
import { TransactionFormModal } from './components/TransactionFormModal';
import { BudgetModal } from './components/BudgetModal';
import { GoogleSheetSyncModal } from './components/GoogleSheetSyncModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { CsvImportModal } from './components/CsvImportModal';
import { exportTransactionsToCsv } from './utils/exportCsv';

export default function App() {
  // 當前選擇月份 (YYYY-MM)
  const [currentMonth, setCurrentMonth] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });

  // 主頁面分頁 Tab ('transactions' | 'analytics' | 'accounts')
  const [activeTab, setActiveTab] = useState<'transactions' | 'analytics' | 'accounts'>('transactions');

  // 核心資料狀態
  const [transactions, setTransactions] = useState<Transaction[]>(() => loadStoredTransactions());
  const [accounts, setAccounts] = useState<Account[]>(() => loadStoredAccounts());
  const [budget, setBudget] = useState<Budget>(() => loadStoredBudget(currentMonth));

  // Firebase Auth & Google Token
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessTokenState] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Google Sheet 雲端狀態
  const [activeSheet, setActiveSheet] = useState<GoogleSheetFile | null>(() => getActiveSheetId());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({
    state: 'idle',
    lastSyncTime: null,
    pendingCount: 0,
  });

  // 彈窗狀態
  const [isTransactionModalOpen, setIsTransactionModalOpen] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
  const [isBudgetModalOpen, setIsBudgetModalOpen] = useState(false);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);

  // 用於防止本機自己更新觸發迴圈
  const isApplyingRemoteSyncRef = useRef(false);

  // 確認視窗 (Destructive action modal)
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmText?: string;
    isDestructive?: boolean;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  // 初始化 Firebase Auth
  useEffect(() => {
    const unsubscribe = initAuth(
      async (currentUser, token) => {
        setUser(currentUser);
        if (token) {
          setAccessTokenState(token);
        }
      },
      () => {
        setUser(null);
        setAccessTokenState(null);
      }
    );
    return () => unsubscribe();
  }, []);

  // 雲端 Firestore 即時雙向同步 (手機 + 電腦端跨裝置即時連動)
  useEffect(() => {
    if (!user) return;

    // 1. 先嘗試拉取一次雲端資料，若雲端已有資料則立即同步到此裝置
    fetchUserFinancials(user.uid).then((cloudData) => {
      if (cloudData && cloudData.transactions && cloudData.transactions.length > 0) {
        isApplyingRemoteSyncRef.current = true;
        setTransactions(cloudData.transactions);
        saveStoredTransactions(cloudData.transactions);

        if (cloudData.accounts && cloudData.accounts.length > 0) {
          setAccounts(cloudData.accounts);
          saveStoredAccounts(cloudData.accounts);
        }

        if (cloudData.activeSheet) {
          setActiveSheet(cloudData.activeSheet);
          setActiveSheetId(cloudData.activeSheet);
        }

        if (cloudData.budgets && cloudData.budgets[currentMonth]) {
          setBudget(cloudData.budgets[currentMonth]);
          saveStoredBudget(cloudData.budgets[currentMonth]);
        }
        setTimeout(() => {
          isApplyingRemoteSyncRef.current = false;
        }, 100);
      } else {
        // 若雲端尚無資料，將本機資料首次推送至雲端
        syncFinancialsToCloud(user.uid, {
          transactions,
          accounts,
          activeSheet,
          budgets: { [currentMonth]: budget },
        });
      }
    });

    // 2. 訂閱即時變更：當另一台裝置（手機或電腦）記帳時，本機即刻自動更新！
    const unsubscribeFirestore = subscribeUserFinancials(user.uid, (cloudData) => {
      if (!cloudData) return;
      isApplyingRemoteSyncRef.current = true;

      if (cloudData.transactions) {
        setTransactions(cloudData.transactions);
        saveStoredTransactions(cloudData.transactions);
      }

      if (cloudData.accounts) {
        setAccounts(cloudData.accounts);
        saveStoredAccounts(cloudData.accounts);
      }

      if (cloudData.activeSheet !== undefined) {
        setActiveSheet(cloudData.activeSheet ?? null);
        setActiveSheetId(cloudData.activeSheet ?? null);
      }

      if (cloudData.budgets && cloudData.budgets[currentMonth]) {
        setBudget(cloudData.budgets[currentMonth]);
        saveStoredBudget(cloudData.budgets[currentMonth]);
      }

      setTimeout(() => {
        isApplyingRemoteSyncRef.current = false;
      }, 100);
    });

    return () => unsubscribeFirestore();
  }, [user?.uid, currentMonth]);

  // 當月份切換時讀取對應月份預算
  useEffect(() => {
    setBudget(loadStoredBudget(currentMonth));
  }, [currentMonth]);

  // 資料異動時自動存至 LocalStorage 並同步至雲端
  const updateTransactions = (newTransactions: Transaction[]) => {
    setTransactions(newTransactions);
    saveStoredTransactions(newTransactions);

    if (user && !isApplyingRemoteSyncRef.current) {
      syncFinancialsToCloud(user.uid, {
        transactions: newTransactions,
        accounts,
        activeSheet,
        budgets: { [currentMonth]: budget },
      });
    }
  };

  const updateAccounts = (newAccounts: Account[]) => {
    setAccounts(newAccounts);
    saveStoredAccounts(newAccounts);

    if (user && !isApplyingRemoteSyncRef.current) {
      syncFinancialsToCloud(user.uid, {
        transactions,
        accounts: newAccounts,
        activeSheet,
        budgets: { [currentMonth]: budget },
      });
    }
  };

  const updateBudget = (newBudget: Budget) => {
    setBudget(newBudget);
    saveStoredBudget(newBudget);

    if (user && !isApplyingRemoteSyncRef.current) {
      syncFinancialsToCloud(user.uid, {
        transactions,
        accounts,
        activeSheet,
        budgets: { [newBudget.month]: newBudget },
      });
    }
  };

  // Google 登入流程
  const handleLogin = async () => {
    setIsLoggingIn(true);
    try {
      const res = await googleSignIn();
      if (res) {
        setUser(res.user);
        setAccessTokenState(res.accessToken);
        setAccessToken(res.accessToken);
      }
    } catch (err: any) {
      console.error('Login error:', err);
      if (err.code !== 'auth/popup-closed-by-user') {
        setConfirmDialog({
          isOpen: true,
          title: 'Google 登入提醒',
          message: err.message || '登入時發生錯誤，請稍後重試。',
          confirmText: '我知道了',
          isDestructive: false,
          onConfirm: () => setConfirmDialog((prev) => ({ ...prev, isOpen: false })),
        });
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  // 一鍵全部歸零 (清空所有記帳記錄與帳戶餘額)
  const handleResetAllData = () => {
    setConfirmDialog({
      isOpen: true,
      title: '確定要將所有記帳資料與帳戶餘額歸零嗎？',
      message:
        '此操作將會清空所有記帳明細，並將所有錢包帳戶餘額重設為 NT$ 0。\n\n所有已登入裝置（手機與電腦）將會同步歸零。',
      confirmText: '確定全部歸零',
      isDestructive: true,
      onConfirm: () => {
        const zeroState = resetAllToZero();
        updateTransactions(zeroState.transactions);
        updateAccounts(zeroState.accounts);
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  // 登出流程
  const handleLogout = async () => {
    await logout();
    setUser(null);
    setAccessTokenState(null);
  };

  // 儲存記帳（新增或編輯）
  const handleSaveTransaction = async (
    data: Omit<Transaction, 'id' | 'createdAt'>,
    id?: string
  ) => {
    let updatedList: Transaction[];

    if (id) {
      // 編輯既有項目
      updatedList = transactions.map((t) =>
        t.id === id
          ? {
              ...t,
              ...data,
              syncedToSheet: false,
            }
          : t
      );
    } else {
      // 新增項目
      const newTransaction: Transaction = {
        ...data,
        id: `tx_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        createdAt: new Date().toISOString(),
        syncedToSheet: false,
      };

      updatedList = [newTransaction, ...transactions];

      // 若已連線試算表且有 Token，背景自動追加寫入 Google Sheet
      if (activeSheet && accessToken) {
        appendTransactionToSheet(accessToken, activeSheet.id, newTransaction).catch((e) =>
          console.warn('Background append to sheet failed, will sync next time', e)
        );
      }
    }

    updateTransactions(updatedList);
  };

  // 複製記帳記錄
  const handleDuplicateTransaction = (transaction: Transaction) => {
    setEditingTransaction({
      ...transaction,
      id: '', // 清除 ID，視為新增
      createdAt: new Date().toISOString(),
      date: new Date().toISOString().split('T')[0], // 預設今天
    });
    setIsTransactionModalOpen(true);
  };

  // 請求刪除記錄 (跳出防呆確認視窗)
  const handleDeleteRequest = (transaction: Transaction) => {
    setConfirmDialog({
      isOpen: true,
      title: '確定要刪除這筆記帳紀錄嗎？',
      message: `您即將刪除「${transaction.date} ${transaction.categoryName} NT$ ${transaction.amount.toLocaleString()}」(${transaction.note || '無備註'})。\n\n此操作無法復原。`,
      confirmText: '確定刪除',
      isDestructive: true,
      onConfirm: async () => {
        const remaining = transactions.filter((t) => t.id !== transaction.id);
        updateTransactions(remaining);
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));

        // 若已綁定 Google Sheet，背景批次更新試算表
        if (activeSheet && accessToken) {
          batchSyncTransactionsToSheet(accessToken, activeSheet.id, remaining).catch(console.error);
        }
      },
    });
  };

  // 批量刪除多筆記帳記錄
  const handleBatchDelete = (transactionIds: string[]) => {
    if (transactionIds.length === 0) return;
    setConfirmDialog({
      isOpen: true,
      title: `確定要批量刪除選取的 ${transactionIds.length} 筆明細嗎？`,
      message: `您即將永久移除這 ${transactionIds.length} 筆記帳明細。此操作無法復原。`,
      confirmText: `確定刪除 (${transactionIds.length})`,
      isDestructive: true,
      onConfirm: async () => {
        const idSet = new Set(transactionIds);
        const remaining = transactions.filter((t) => !idSet.has(t.id));
        updateTransactions(remaining);
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));

        if (activeSheet && accessToken) {
          batchSyncTransactionsToSheet(accessToken, activeSheet.id, remaining).catch(console.error);
        }
      },
    });
  };

  // CSV 匯入處理
  const handleCsvImport = (imported: Transaction[], mode: 'append' | 'replace') => {
    let updated: Transaction[];
    if (mode === 'replace') {
      updated = imported;
    } else {
      updated = [...imported, ...transactions];
    }
    updateTransactions(updated);

    if (activeSheet && accessToken) {
      batchSyncTransactionsToSheet(accessToken, activeSheet.id, updated).catch(console.error);
    }
  };

  // 選擇並綁定 Google 試算表
  const handleSelectSheet = (sheet: GoogleSheetFile) => {
    setActiveSheet(sheet);
    setActiveSheetId(sheet);
    setSyncStatus({
      state: 'synced',
      lastSyncTime: new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }),
      pendingCount: 0,
    });

    if (user) {
      syncFinancialsToCloud(user.uid, {
        transactions,
        accounts,
        activeSheet: sheet,
        budgets: { [currentMonth]: budget },
      });
    }
  };

  // 解除綁定 Google 試算表 (跳出確認視窗)
  const handleDisconnectSheet = () => {
    setConfirmDialog({
      isOpen: true,
      title: '解除 Google 試算表連線？',
      message: '解除連線後，新的記帳紀錄將僅儲存在本機與雲端帳號中，不會再自動同步至 Google 雲端試算表。',
      confirmText: '解除連線',
      isDestructive: false,
      onConfirm: () => {
        setActiveSheet(null);
        setActiveSheetId(null);
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));

        if (user) {
          syncFinancialsToCloud(user.uid, {
            transactions,
            accounts,
            activeSheet: null,
            budgets: { [currentMonth]: budget },
          });
        }
      },
    });
  };

  // 從 Google Sheet 重新拉取資料 (Pull)
  const handlePullFromSheet = async () => {
    if (!activeSheet || !accessToken) return;

    setConfirmDialog({
      isOpen: true,
      title: '從 Google 試算表拉取覆蓋？',
      message: `即將從雲端「${activeSheet.name}」讀取所有資料並同步至本機與所有裝置。若有尚未上傳的異動將會以試算表為主。確定要繼續嗎？`,
      confirmText: '確認同步拉取',
      isDestructive: false,
      onConfirm: async () => {
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
        setSyncStatus((prev) => ({ ...prev, state: 'syncing' }));
        try {
          const sheetRecords = await readTransactionsFromSheet(accessToken, activeSheet.id);
          if (sheetRecords.length > 0) {
            updateTransactions(sheetRecords);
          }
          setSyncStatus({
            state: 'synced',
            lastSyncTime: new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }),
            pendingCount: 0,
          });
        } catch (err: any) {
          setSyncStatus({
            state: 'error',
            lastSyncTime: null,
            errorMessage: err.message,
            pendingCount: 0,
          });
          alert(`讀取 Google 試算表失敗: ${err.message}`);
        }
      },
    });
  };

  // 推送所有本機資料覆寫至 Google Sheet (Push)
  const handlePushToSheet = async () => {
    if (!activeSheet || !accessToken) return;

    setConfirmDialog({
      isOpen: true,
      title: '上傳覆蓋至 Google 試算表？',
      message: `即將將共 ${transactions.length} 筆記帳明細完整寫入雲端「${activeSheet.name}」。確定要執行此操作嗎？`,
      confirmText: '確認上傳寫入',
      isDestructive: false,
      onConfirm: async () => {
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
        setSyncStatus((prev) => ({ ...prev, state: 'syncing' }));
        try {
          await batchSyncTransactionsToSheet(accessToken, activeSheet.id, transactions);
          setSyncStatus({
            state: 'synced',
            lastSyncTime: new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }),
            pendingCount: 0,
          });
          alert('成功將所有記帳資料同步至 Google 試算表！');
        } catch (err: any) {
          setSyncStatus({
            state: 'error',
            lastSyncTime: null,
            errorMessage: err.message,
            pendingCount: 0,
          });
          alert(`上傳試算表失敗: ${err.message}`);
        }
      },
    });
  };

  // 全域鍵盤快捷鍵 (Desktop Web Experience)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isInput =
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          (activeEl as HTMLElement).isContentEditable);

      if (e.key === 'Escape') {
        setIsTransactionModalOpen(false);
        setIsBudgetModalOpen(false);
        setIsSyncModalOpen(false);
        setIsShortcutsModalOpen(false);
        setIsImportModalOpen(false);
        return;
      }

      if (isInput) return;

      if (e.key === 'n' || e.key === 'N' || e.key === '+') {
        e.preventDefault();
        setEditingTransaction(null);
        setIsTransactionModalOpen(true);
      } else if (e.key === '/') {
        e.preventDefault();
        const searchInput = document.getElementById('transaction-search-input');
        if (searchInput) {
          searchInput.focus();
        }
      } else if (e.key === '1') {
        setActiveTab('transactions');
      } else if (e.key === '2') {
        setActiveTab('analytics');
      } else if (e.key === '3') {
        setActiveTab('accounts');
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        setIsSyncModalOpen(true);
      } else if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        setIsBudgetModalOpen(true);
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        setIsImportModalOpen(true);
      } else if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        exportTransactionsToCsv(transactions, `記帳明細_${currentMonth}`);
      } else if (e.key === '?') {
        e.preventDefault();
        setIsShortcutsModalOpen(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [transactions, currentMonth]);

  return (
    <div className="min-h-screen bg-slate-100/60 text-slate-900 flex flex-col font-sans selection:bg-emerald-100 selection:text-emerald-900 pb-[env(safe-area-inset-bottom,0px)]">
      {/* Top Navbar */}
      <Navbar
        currentMonth={currentMonth}
        onMonthChange={setCurrentMonth}
        user={user}
        isLoggingIn={isLoggingIn}
        onLogin={handleLogin}
        onLogout={handleLogout}
        activeSheet={activeSheet}
        syncStatus={syncStatus}
        onOpenSyncModal={() => setIsSyncModalOpen(true)}
        onOpenNewTransaction={() => {
          setEditingTransaction(null);
          setIsTransactionModalOpen(true);
        }}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onOpenShortcutsModal={() => setIsShortcutsModalOpen(true)}
        onOpenImportModal={() => setIsImportModalOpen(true)}
      />

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8 pb-24 sm:pb-8">
        
        {/* Month Financial Overview Metric Cards */}
        <OverviewCards
          transactions={transactions}
          currentMonth={currentMonth}
          budget={budget}
          onOpenBudgetModal={() => setIsBudgetModalOpen(true)}
        />

        {/* Tab Views */}
        {activeTab === 'transactions' && (
          <TransactionList
            transactions={transactions}
            currentMonth={currentMonth}
            accounts={accounts}
            onEdit={(t) => {
              setEditingTransaction(t);
              setIsTransactionModalOpen(true);
            }}
            onDeleteRequest={handleDeleteRequest}
            onBatchDelete={handleBatchDelete}
            onDuplicate={handleDuplicateTransaction}
            onOpenSyncModal={() => setIsSyncModalOpen(true)}
            onOpenImportModal={() => setIsImportModalOpen(true)}
          />
        )}

        {activeTab === 'analytics' && (
          <AnalyticsView
            transactions={transactions}
            currentMonth={currentMonth}
            budget={budget}
            onOpenBudgetModal={() => setIsBudgetModalOpen(true)}
          />
        )}

        {activeTab === 'accounts' && (
          <AccountsView
            accounts={accounts}
            transactions={transactions}
            onUpdateAccounts={updateAccounts}
            onOpenNewTransfer={() => {
              setEditingTransaction(null);
              setIsTransactionModalOpen(true);
            }}
            onResetAllData={handleResetAllData}
          />
        )}

      </main>

      {/* Mobile Fixed Bottom Navigation Bar */}
      <MobileBottomNav
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onOpenNewTransaction={() => {
          setEditingTransaction(null);
          setIsTransactionModalOpen(true);
        }}
        onOpenSyncModal={() => setIsSyncModalOpen(true)}
        syncStatus={syncStatus}
        hasActiveSheet={Boolean(activeSheet)}
      />

      {/* Transaction Entry/Edit Modal */}
      <TransactionFormModal
        isOpen={isTransactionModalOpen}
        onClose={() => {
          setIsTransactionModalOpen(false);
          setEditingTransaction(null);
        }}
        onSave={handleSaveTransaction}
        editTransaction={editingTransaction}
        accounts={accounts}
      />

      {/* Monthly Budget Setup Modal */}
      <BudgetModal
        isOpen={isBudgetModalOpen}
        onClose={() => setIsBudgetModalOpen(false)}
        budget={budget}
        onSaveBudget={updateBudget}
      />

      {/* Google Drive & Sheets Sync Management Modal */}
      <GoogleSheetSyncModal
        isOpen={isSyncModalOpen}
        onClose={() => setIsSyncModalOpen(false)}
        accessToken={accessToken}
        activeSheet={activeSheet}
        syncStatus={syncStatus}
        onSelectSheet={handleSelectSheet}
        onDisconnectSheet={handleDisconnectSheet}
        onPullFromSheet={handlePullFromSheet}
        onPushToSheet={handlePushToSheet}
        onExportCsv={() => exportTransactionsToCsv(transactions, '記帳明細備份')}
        transactions={transactions}
        accounts={accounts}
        budget={budget}
        onRestoreBackup={(backup) => {
          updateTransactions(backup.transactions);
          if (backup.accounts) updateAccounts(backup.accounts);
          if (backup.budgets && backup.budgets[currentMonth]) {
            updateBudget(backup.budgets[currentMonth]);
          }
        }}
      />

      {/* Keyboard Shortcuts Guide Modal */}
      <KeyboardShortcutsModal
        isOpen={isShortcutsModalOpen}
        onClose={() => setIsShortcutsModalOpen(false)}
      />

      {/* CSV Import Modal */}
      <CsvImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onImport={handleCsvImport}
        accounts={accounts}
      />

      {/* Action Confirmation Dialog */}
      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        message={confirmDialog.message}
        confirmText={confirmDialog.confirmText}
        isDestructive={confirmDialog.isDestructive}
        onConfirm={confirmDialog.onConfirm}
        onCancel={() => setConfirmDialog((prev) => ({ ...prev, isOpen: false }))}
      />

      {/* Desktop Footer (Hidden on mobile) */}
      <footer className="hidden sm:flex border-t border-slate-200/80 bg-white/70 backdrop-blur-xs py-4 px-4 text-center text-xs text-slate-500 flex-col sm:flex-row items-center justify-between max-w-7xl mx-auto w-full gap-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-700">記帳</span>
          <span>·</span>
          <span>雲端多裝置即時同步</span>
        </div>
        <div className="flex items-center gap-4 text-slate-400">
          <button
            onClick={() => setIsShortcutsModalOpen(true)}
            className="hover:text-slate-700 underline"
          >
            快捷鍵指南 (?)
          </button>
          <button
            onClick={() => setIsImportModalOpen(true)}
            className="hover:text-slate-700 underline"
          >
            匯入 CSV (I)
          </button>
          <button
            onClick={() => exportTransactionsToCsv(transactions, `記帳明細_${currentMonth}`)}
            className="hover:text-slate-700 underline"
          >
            匯出 CSV (E)
          </button>
        </div>
      </footer>
    </div>
  );
}
