const sizeLimit = 1_500_000;

export async function prepareCampaignImage(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("請選擇 JPG、PNG 或 WebP 圖片");
  }
  if (file.size <= sizeLimit) return file;
  if (file.size > 20_000_000) throw new Error("圖片超過 20 MB，請縮小後再試");

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx || !image.naturalWidth || !image.naturalHeight) throw new Error("無法讀取圖片");
    // Scale proportionally and keep transparency when the browser supports WebP.
    for (const maxSide of [1800, 1440, 1080, 800]) {
      const ratio = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.85));
      if (blob && blob.size <= sizeLimit && ["image/webp", "image/png"].includes(blob.type)) {
        return new File([blob], blob.type === "image/webp" ? "campaign.webp" : "campaign.png", { type: blob.type });
      }
    }
    throw new Error("圖片壓縮後仍超過 1.5 MB，請縮小後再試");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function uploadCampaignImage(form: FormData, progress: (percent: number) => void) {
  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/staff/member-points/gifts/image");
    xhr.responseType = "json";
    xhr.timeout = 30_000;
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) progress(Math.min(99, Math.round(100 * event.loaded / event.total)));
    };
    const failed = () => reject(new Error("圖片上傳未完成，請確認網路後重試"));
    xhr.onerror = failed;
    xhr.ontimeout = failed;
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && typeof xhr.response?.url === "string") {
        resolve(xhr.response.url);
      } else {
        reject(new Error(xhr.status === 403 ? "目前帳號無圖片上傳權限" : "圖片上傳失敗，請確認格式和檔案大小"));
      }
    };
    xhr.send(form);
  });
}
