import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import { MotionConfig } from "motion/react";
import BottomNav from "@/components/nav/BottomNav";
import ChatWidget from "@/components/ChatWidget";
import Nav from "@/components/nav/Nav";
import OnboardingTour from "@/components/onboarding/OnboardingTour";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Game Library",
  description: "Track which games you have and which you want across your datfile collection.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <MotionConfig reducedMotion="user">
          <Nav />
          <main className="mx-auto w-full max-w-5xl flex-1 px-4 pb-24 pt-6 md:pb-16 md:pt-8">{children}</main>
          <BottomNav />
          <ChatWidget />
          <OnboardingTour />
        </MotionConfig>
      </body>
    </html>
  );
}
