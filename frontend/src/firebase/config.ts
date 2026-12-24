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

export const firebaseConfig = {
  projectId: 'paradiddle-studio',
  appId: '1:875669121520:web:18b3f649604b61f7101535',
  storageBucket: 'paradiddle-studio.firebasestorage.app',
  apiKey: 'AIzaSyDhmkiV09sayLFDBnPr1WOXhiZXQsf8DKc',
  authDomain: 'paradiddle-studio.firebaseapp.com',
  messagingSenderId: '875669121520',
};

export const firebaseApp = initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);
export const db = getFirestore(firebaseApp);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export {
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut,
  onAuthStateChanged,
};
export type { User };
