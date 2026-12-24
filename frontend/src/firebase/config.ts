import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getStorage } from 'firebase/storage';

export const firebaseConfig = {
  projectId: 'paradiddle-studio',
  appId: '1:875669121520:web:18b3f649604b61f7101535',
  storageBucket: 'paradiddle-studio.firebasestorage.app',
  apiKey: 'AIzaSyDhmkiV09sayLFDBnPr1WOXhiZXQsf8DKc',
  authDomain: 'paradiddle-studio.firebaseapp.com',
  messagingSenderId: '875669121520',
};

export const FUNCTIONS_REGION = 'southamerica-east1';

export const firebaseApp = initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);
export const db = getFirestore(firebaseApp);
export const functions = getFunctions(firebaseApp, FUNCTIONS_REGION);
export const storage = getStorage(firebaseApp);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export {
  httpsCallable,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut,
  onAuthStateChanged,
};
export type { User };
