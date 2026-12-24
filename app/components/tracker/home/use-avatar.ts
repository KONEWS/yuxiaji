import { useEffect, useRef, useState } from "react";
import { uploadAvatar } from "../../../lib/client/preferences";
import type { Notify } from "./use-toast";

export function useAvatar(setToast: Notify) {
  const [avatarUrl, setAvatarUrl] = useState("");
  const avatarPreferenceLoaded = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const savedAvatar = window.localStorage.getItem("yuexiaji:avatar");
        if (savedAvatar?.startsWith("data:image/")) setAvatarUrl((current) => current || savedAvatar);
      } catch {
        // Local storage can be unavailable in privacy-restricted browsers.
      } finally {
        avatarPreferenceLoaded.current = true;
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!avatarPreferenceLoaded.current) return;
    try {
      if (avatarUrl) window.localStorage.setItem("yuexiaji:avatar", avatarUrl);
      else window.localStorage.removeItem("yuexiaji:avatar");
    } catch {
      window.setTimeout(() => setToast("头像保存失败，图片可能过大"), 0);
    }
  }, [avatarUrl, setToast]);
  const chooseAvatar = async (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setToast("请选择图片文件");
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setToast("头像图片不能超过 2 MB");
      return;
    }
    try {
      const payload = await uploadAvatar(file);
      setAvatarUrl(payload.url);
      setToast("头像已更新并保存");
      return;
    } catch {
      // 未登录或本地开发环境无法使用对象存储时，保留浏览器本地头像。
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setAvatarUrl(reader.result);
        setToast("头像已更新");
      }
    };
    reader.onerror = () => setToast("头像读取失败");
    reader.readAsDataURL(file);
  };
  const resetAvatar = () => {
    setAvatarUrl("");
    setToast("已恢复默认头像");
  };

  return { avatarUrl, setAvatarUrl, chooseAvatar, resetAvatar };
}
