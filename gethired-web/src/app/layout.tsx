import type { Metadata } from "next";
import { AppProviders } from "@/components/providers/AppProviders";
import "./globals.css";

export const metadata: Metadata = {
  title: "GetHired Studio — AI Resume Agent & PDF Builder",
  description:
    "Edit, tailor, version, and export ATS-friendly vector PDF resumes through natural language with full preview & approval control.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
