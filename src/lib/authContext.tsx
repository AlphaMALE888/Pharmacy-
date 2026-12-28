import { createContext, useContext, type ReactNode } from 'react';

const StaffAuthContext = createContext<boolean>(false);

export function StaffAuthProvider({
  isSignedIn,
  children,
}: {
  isSignedIn: boolean;
  children: ReactNode;
}) {
  return <StaffAuthContext.Provider value={isSignedIn}>{children}</StaffAuthContext.Provider>;
}

export function useIsStaffSignedIn(): boolean {
  return useContext(StaffAuthContext);
}
