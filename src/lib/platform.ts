import { invoke, isTauri } from '@tauri-apps/api/core'
export const nativeApp = isTauri()
export const nativeMobile = nativeApp && (
  /Android|iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
)
export const nativeDesktop = nativeApp && !nativeMobile

export async function saveFile(name: string, blob: Blob): Promise<boolean> {
  if (nativeApp) {
    if (blob.size > 64 * 1024 * 1024) throw Error('This export exceeds the 64 MiB file limit.')
    // Android's WebView IPC transports JSON rather than binary request bodies.
    const payload = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
    return invoke('save_export', {
      name: name.replace(/[^a-z0-9 ._-]/gi, '_'),
      payload,
    })
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
  return true
}

export async function copyText(text: string) {
  if (nativeApp) {
    const { writeText } = await import('@tauri-apps/plugin-clipboard-manager')
    await writeText(text)
  } else {
    await navigator.clipboard.writeText(text)
  }
}

export const showNativeAbout = () => invoke('about')
export const openNativeLink = (url: string) => invoke('open_external', { url })

export async function nativeNotificationPermission(request = false): Promise<NotificationPermission> {
  const { isPermissionGranted, requestPermission } = await import('@tauri-apps/plugin-notification')
  if (await isPermissionGranted()) return 'granted'
  return request ? requestPermission() : 'default'
}

export async function sendNativeNotification(title: string, body: string) {
  const { sendNotification } = await import('@tauri-apps/plugin-notification')
  sendNotification({ title, body })
}
