import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  onSnapshot,
  Unsubscribe,
} from 'firebase/firestore';
import { initializeApp, getApps, getApp } from 'firebase/app';
import firebaseConfig from '../../firebase-applet-config.json';
import { Transaction, Account, Budget, GoogleSheetFile } from '../types';

// Initialize Firebase & Firestore
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
export const db = getFirestore(app);

export interface UserFinancialData {
  transactions: Transaction[];
  accounts: Account[];
  budgets?: Record<string, Budget>;
  activeSheet?: GoogleSheetFile | null;
  updatedAt?: string;
}

// 監聽雲端資料變更 (即時雙向多裝置同步)
export const subscribeUserFinancials = (
  uid: string,
  onData: (data: UserFinancialData) => void,
  onError?: (err: Error) => void
): Unsubscribe => {
  const userDocRef = doc(db, 'users', uid, 'data', 'financials');

  return onSnapshot(
    userDocRef,
    (snapshot) => {
      if (snapshot.exists()) {
        const data = snapshot.data() as UserFinancialData;
        onData(data);
      }
    },
    (error) => {
      console.warn('Firestore real-time sync subscription error:', error);
      if (onError) onError(error);
    }
  );
};

// 讀取單次雲端資料
export const fetchUserFinancials = async (
  uid: string
): Promise<UserFinancialData | null> => {
  try {
    const userDocRef = doc(db, 'users', uid, 'data', 'financials');
    const snapshot = await getDoc(userDocRef);
    if (snapshot.exists()) {
      return snapshot.data() as UserFinancialData;
    }
    return null;
  } catch (error) {
    console.error('Failed to fetch user financials from Firestore:', error);
    return null;
  }
};

// 儲存資料至雲端 (手機或電腦端異動時呼叫)
let debounceTimer: any = null;
export const syncFinancialsToCloud = async (
  uid: string,
  data: UserFinancialData
) => {
  if (!uid) return;
  
  // Debounce cloud write to prevent quota spikes while keeping it responsive
  if (debounceTimer) clearTimeout(debounceTimer);

  debounceTimer = setTimeout(async () => {
    try {
      const userDocRef = doc(db, 'users', uid, 'data', 'financials');
      await setDoc(
        userDocRef,
        {
          transactions: data.transactions,
          accounts: data.accounts,
          budgets: data.budgets || {},
          activeSheet: data.activeSheet ?? null,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    } catch (error) {
      console.error('Failed to sync financials to Firestore cloud:', error);
    }
  }, 300);
};
