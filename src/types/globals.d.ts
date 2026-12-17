export {};

declare global {
  interface Window {
    electronAPI: {
      selectWeChatDataDir: () => Promise<any>
      startWechatExport: () => Promise<any>
      getAppDataPath: () => Promise<string>
      saveJson: (filePath: string, data: string) => Promise<boolean>
      readJson: (filePath: string) => Promise<string | null>
      copyFile: (src: string, destDir: string, newName: string) => Promise<string | null>
      selectImageFile: () => Promise<string | null>
      deleteFile: (filePath: string) => Promise<boolean>
      listFiles: (dirPath: string) => Promise<string[]>
      readFileAsBase64: (filePath: string) => Promise<string | null>
      onBeforeClose: (callback: () => void) => void
      confirmClose: () => Promise<void>
    }
  }
}
