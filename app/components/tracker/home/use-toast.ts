import { useEffect, useState } from "react";

export type Notify = (message: string) => void;

export function useToast() {
  const [toast, setToast] = useState("");

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2300);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return { toast, setToast };
}
