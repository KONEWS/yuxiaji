import { useEffect, useRef, useState } from "react";
import { uploadAvatar } from "../../../lib/client/preferences";
import type { Notify } from "./use-toast";

export function useAvatar(setToast: Notify) {
  const [savedAvatarUrl, setAvatarUrl] = useState("");
  const [localPreview, setLocalPreview] = useState("");
  const avatarUrl = localPreview || savedAvatarUrl;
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
      window.setTimeout(() => setToast(localPreview
        ? "头像上传和本地保存失败，仅本页可见"
        : "浏览器未能保存头像缓存"), 0);
    }
  }, [avatarUrl, localPreview, setToast]);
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
      setLocalPreview("");
      setAvatarUrl(payload.url);
      setToast("头像已更新并保存");
      return;
    } catch {
      // Keep the previous cloud preference when falling back to a local preview.
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setLocalPreview(reader.result);
        setToast("头像上传失败，仅在此浏览器显示");
      }
    };
    reader.onerror = () => setToast("头像上传失败，也无法读取本地图片");
    reader.readAsDataURL(file);
  };
  const resetAvatar = () => {
    setLocalPreview("");
    setAvatarUrl("");
    setToast("已恢复默认头像");
  };

  const avatarImage = savedAvatarUrl.startsWith("/api/avatar") ? savedAvatarUrl : "";
  return { avatarUrl, avatarImage, setAvatarUrl, chooseAvatar, resetAvatar };
}
