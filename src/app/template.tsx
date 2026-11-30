import type { ReactNode } from "react";

export default function Template({ children }: { children: ReactNode }) {
  return (
    <div className="animate-[page-in_150ms_ease-out] motion-reduce:animate-none">{children}</div>
  );
}
