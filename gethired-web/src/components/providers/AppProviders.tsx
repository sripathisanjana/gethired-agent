"use client";

import React from "react";
import { Toaster } from "react-hot-toast";
import { AppProvider } from "@/context/AppContext";

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <AppProvider>
      {children}
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 3200,
          style: {
            borderRadius: "10px",
            background: "#0f172a",
            color: "#f8fafc",
            fontSize: "13px",
          },
        }}
      />
    </AppProvider>
  );
}
