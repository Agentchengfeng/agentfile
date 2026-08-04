// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import * as electron from "electron";
import { FastAverageColor } from "fast-average-color";
import fs from "fs";
import * as child_process from "node:child_process";
import * as path from "path";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import { Readable } from "stream";
import { RpcApi } from "../frontend/app/store/wshclientapi";
import { getWebServerEndpoint } from "../frontend/util/endpoints";
import * as keyutil from "../frontend/util/keyutil";
import { fireAndForget, parseDataUrl } from "../frontend/util/util";
import { callWithOriginalXdgCurrentDesktopAsync, unamePlatform } from "./emain-platform";
import { getWaveTabViewByWebContentsId } from "./emain-tabview";
import { handleCtrlShiftState } from "./emain-util";
import { getWaveVersion } from "./emain-wavesrv";
import {
    createNewWaveWindow,
    focusedWaveWindow,
    getWaveWindowByWebContentsId,
    openFileInNewTab,
} from "./emain-window";
import { ElectronWshClient } from "./emain-wsh";

const electronApp = electron.app;

type UrlInSessionResult = {
    stream: Readable;
    mimeType: string;
    fileName: string;
};

type DirectoryOpenTarget = "finder";

type OpenDirectoryTargetRequest = {
    target: DirectoryOpenTarget;
    cwd: string;
    connection?: string | null;
};

function spawnDetached(command: string, args: string[], options?: child_process.SpawnOptions) {
    const child = child_process.spawn(command, args, {
        ...options,
        detached: true,
        stdio: "ignore",
    });
    child.unref();
}

function expandLocalHomePath(filePath: string): string {
    if (filePath === "~") {
        return electronApp.getPath("home");
    }
    if (filePath?.startsWith("~/")) {
        return path.join(electronApp.getPath("home"), filePath.slice(2));
    }
    return filePath;
}

function isLocalDirectoryConnection(connection?: string | null): boolean {
    return connection == null || connection.trim() === "" || connection === "local";
}

function listDirectoryOpenTargets(connection?: string | null): DirectoryOpenTarget[] {
    return unamePlatform === "darwin" && isLocalDirectoryConnection(connection) ? ["finder"] : [];
}

async function openDirectoryTarget(request: OpenDirectoryTargetRequest) {
    if (request?.target !== "finder" || !request.cwd?.trim()) {
        return;
    }
    if (unamePlatform !== "darwin" || !isLocalDirectoryConnection(request.connection)) {
        electron.dialog.showErrorBox("打开失败", "Finder 只支持打开本地目录。");
        return;
    }
    spawnDetached("open", ["-a", "Finder", expandLocalHomePath(request.cwd)]);
}

function getSingleHeaderVal(headers: Record<string, string | string[]>, key: string): string {
    const val = headers[key];
    if (val == null) {
        return null;
    }
    if (Array.isArray(val)) {
        return val[0];
    }
    return val;
}

function cleanMimeType(mimeType: string): string {
    if (mimeType == null) {
        return null;
    }
    const parts = mimeType.split(";");
    return parts[0].trim();
}

function getFileNameFromUrl(url: string): string {
    try {
        const pathname = new URL(url).pathname;
        const filename = pathname.substring(pathname.lastIndexOf("/") + 1);
        return filename;
    } catch (e) {
        return null;
    }
}

function getUrlInSession(session: Electron.Session, url: string): Promise<UrlInSessionResult> {
    return new Promise((resolve, reject) => {
        if (url.startsWith("data:")) {
            try {
                const parsed = parseDataUrl(url);
                const buffer = Buffer.from(parsed.buffer);
                const readable = Readable.from(buffer);
                resolve({ stream: readable, mimeType: parsed.mimeType, fileName: "image" });
            } catch (err) {
                return reject(err);
            }
            return;
        }
        const request = electron.net.request({
            url,
            method: "GET",
            session,
        });
        const readable = new Readable({
            read() {},
        });
        request.on("response", (response) => {
            const statusCode = response.statusCode;
            if (statusCode < 200 || statusCode >= 300) {
                readable.destroy();
                request.abort();
                reject(new Error(`HTTP request failed with status ${statusCode}: ${response.statusMessage || ""}`));
                return;
            }

            const mimeType = cleanMimeType(getSingleHeaderVal(response.headers, "content-type"));
            const fileName = getFileNameFromUrl(url) || "image";
            response.on("data", (chunk) => {
                readable.push(chunk);
            });
            response.on("end", () => {
                readable.push(null);
                resolve({ stream: readable, mimeType, fileName });
            });
            response.on("error", (err) => {
                readable.destroy(err);
                reject(err);
            });
        });
        request.on("error", (err) => {
            readable.destroy(err);
            reject(err);
        });
        request.end();
    });
}

function saveImageFileWithNativeDialog(defaultFileName: string, mimeType: string, readStream: Readable) {
    if (defaultFileName == null || defaultFileName == "") {
        defaultFileName = "image";
    }
    const ww = focusedWaveWindow;
    if (ww == null) {
        return;
    }
    const mimeToExtension: { [key: string]: string } = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/gif": "gif",
        "image/webp": "webp",
        "image/bmp": "bmp",
        "image/tiff": "tiff",
        "image/heic": "heic",
        "image/svg+xml": "svg",
    };
    function addExtensionIfNeeded(fileName: string, mimeType: string): string {
        const extension = mimeToExtension[mimeType];
        if (!path.extname(fileName) && extension) {
            return `${fileName}.${extension}`;
        }
        return fileName;
    }
    defaultFileName = addExtensionIfNeeded(defaultFileName, mimeType);
    electron.dialog
        .showSaveDialog(ww, {
            title: "保存图片",
            defaultPath: defaultFileName,
            filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "heic"] }],
        })
        .then((file) => {
            if (file.canceled) {
                return;
            }
            const writeStream = fs.createWriteStream(file.filePath);
            readStream.pipe(writeStream);
            writeStream.on("finish", () => {
                console.log("saved file", file.filePath);
            });
            writeStream.on("error", (err) => {
                console.log("error saving file (writeStream)", err);
                readStream.destroy();
            });
            readStream.on("error", (err) => {
                console.error("error saving file (readStream)", err);
                writeStream.destroy();
            });
        })
        .catch((err) => {
            console.log("error trying to save file", err);
        });
}

export function initIpcHandlers() {
    electron.ipcMain.on("open-external", (event, url) => {
        if (url && typeof url === "string") {
            fireAndForget(() =>
                callWithOriginalXdgCurrentDesktopAsync(() =>
                    electron.shell.openExternal(url).catch((err) => {
                        console.error(`Failed to open URL ${url}:`, err);
                    })
                )
            );
        } else {
            console.error("Invalid URL received in open-external event:", url);
        }
    });

    electron.ipcMain.on("download", (event, payload) => {
        const baseName = encodeURIComponent(path.basename(payload.filePath));
        const streamingUrl =
            getWebServerEndpoint() + "/wave/stream-file/" + baseName + "?path=" + encodeURIComponent(payload.filePath);
        event.sender.downloadURL(streamingUrl);
    });

    electron.ipcMain.on("get-cursor-point", (event) => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (tabView == null) {
            event.returnValue = null;
            return;
        }
        const screenPoint = electron.screen.getCursorScreenPoint();
        const windowRect = tabView.getBounds();
        const retVal: Electron.Point = {
            x: screenPoint.x - windowRect.x,
            y: screenPoint.y - windowRect.y,
        };
        event.returnValue = retVal;
    });

    electron.ipcMain.handle("capture-screenshot", async (event, rect) => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (!tabView) {
            throw new Error("No tab view found for the given webContents id");
        }
        const image = await tabView.webContents.capturePage(rect);
        const base64String = image.toPNG().toString("base64");
        return `data:image/png;base64,${base64String}`;
    });

    electron.ipcMain.on("get-env", (event, varName) => {
        event.returnValue = process.env[varName] ?? null;
    });

    electron.ipcMain.on("get-about-modal-details", (event) => {
        event.returnValue = getWaveVersion() as AboutModalDetails;
    });

    electron.ipcMain.on("get-zoom-factor", (event) => {
        event.returnValue = event.sender.getZoomFactor();
    });

    electron.ipcMain.on("set-keyboard-chord-mode", (event) => {
        event.returnValue = null;
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        tabView?.setKeyboardChordMode(true);
    });

    const fac = new FastAverageColor();
    electron.ipcMain.on("update-window-controls-overlay", async (event, rect: Dimensions) => {
        if (unamePlatform === "darwin") return;
        try {
            const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
            if (fullConfig?.settings?.["window:nativetitlebar"] && unamePlatform !== "win32") return;

            const zoomFactor = event.sender.getZoomFactor();
            const electronRect: Electron.Rectangle = {
                x: rect.left * zoomFactor,
                y: rect.top * zoomFactor,
                height: rect.height * zoomFactor,
                width: rect.width * zoomFactor,
            };
            const overlay = await event.sender.capturePage(electronRect);
            const overlayBuffer = overlay.toPNG();
            const png = PNG.sync.read(overlayBuffer);
            const color = fac.prepareResult(fac.getColorFromArray4(png.data));
            const ww = getWaveWindowByWebContentsId(event.sender.id);
            ww.setTitleBarOverlay({
                color: unamePlatform === "linux" ? color.rgba : "#00000000",
                symbolColor: color.isDark ? "white" : "black",
            });
        } catch (e) {
            console.error("Error updating window controls overlay:", e);
        }
    });

    electron.ipcMain.on("quicklook", (event, filePath: string) => {
        if (unamePlatform !== "darwin") return;
        child_process.execFile("/usr/bin/qlmanage", ["-p", filePath], (error, stdout, stderr) => {
            if (error) {
                console.error(`Error opening Quick Look: ${error}`);
            }
        });
    });

    electron.ipcMain.on("open-native-path", (event, filePath: string) => {
        console.log("open-native-path", filePath);
        filePath = filePath.replace("~", electronApp.getPath("home"));
        fireAndForget(() =>
            callWithOriginalXdgCurrentDesktopAsync(() =>
                electron.shell.openPath(filePath).then((excuse) => {
                    if (excuse) console.error(`Failed to open ${filePath} in native application: ${excuse}`);
                })
            )
        );
    });

    electron.ipcMain.on("open-directory-target", (_event, request: OpenDirectoryTargetRequest) => {
        fireAndForget(() =>
            callWithOriginalXdgCurrentDesktopAsync(async () => {
                await openDirectoryTarget(request);
            })
        );
    });

    electron.ipcMain.handle("list-directory-open-targets", (_event, connection?: string | null) => {
        return listDirectoryOpenTargets(connection);
    });

    electron.ipcMain.on("open-file-in-browser", (event, filePath: string) => {
        console.log("open-file-in-browser", filePath);
        filePath = filePath.replace("~", electronApp.getPath("home"));
        const fileUrl = pathToFileURL(filePath).toString();
        fireAndForget(() =>
            callWithOriginalXdgCurrentDesktopAsync(() =>
                electron.shell.openExternal(fileUrl).catch((err) => {
                    console.error(`Failed to open ${filePath} in browser:`, err);
                })
            )
        );
    });

    electron.ipcMain.on("show-item-in-folder", (event, filePath: string) => {
        console.log("show-item-in-folder", filePath);
        filePath = filePath.replace("~", electronApp.getPath("home"));
        fireAndForget(() =>
            callWithOriginalXdgCurrentDesktopAsync(async () => {
                electron.shell.showItemInFolder(filePath);
            })
        );
    });

    electron.ipcMain.on("set-window-init-status", (event, status: "ready" | "wave-ready") => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (tabView != null && tabView.initResolve != null) {
            if (status === "ready") {
                tabView.initResolve();
                if (tabView.savedInitOpts) {
                    console.log("savedInitOpts calling wave-init", tabView.waveTabId);
                    tabView.webContents.send("wave-init", tabView.savedInitOpts);
                }
            } else if (status === "wave-ready") {
                tabView.waveReadyResolve();
            }
            return;
        }

        console.log("set-window-init-status: no window found for webContentsId", event.sender.id);
    });

    electron.ipcMain.on("fe-log", (event, logStr: string) => {
        console.log("fe-log", logStr);
    });

    electron.ipcMain.on("native-paste", (event) => {
        event.sender.paste();
    });

    electron.ipcMain.on("open-new-window", () => fireAndForget(createNewWaveWindow));
    electron.ipcMain.on("open-file-in-new-tab", (event, request: FileWindowOpenRequest) =>
        fireAndForget(() => openFileInNewTab(event.sender.id, request))
    );

    electron.ipcMain.on("do-refresh", (event) => {
        event.sender.reloadIgnoringCache();
    });

    electron.ipcMain.handle("write-clipboard-text", (_event, text: string) => {
        electron.clipboard.writeText(text ?? "");
    });

    electron.ipcMain.handle("write-clipboard-html", (_event, payload: { html?: string; text?: string } | null) => {
        const html = payload?.html ?? "";
        const text = payload?.text ?? "";
        electron.clipboard.write({
            html,
            text,
        });
    });

    electron.ipcMain.handle("read-clipboard-files", () => {
        // macOS: read file paths from pasteboard
        if (unamePlatform === "darwin") {
            try {
                const result = child_process.execFileSync("/usr/bin/osascript", [
                    "-e",
                    'set theFiles to {}\n' +
                    'try\n' +
                    '  set theClip to the clipboard as «class furl»\n' +
                    '  set end of theFiles to POSIX path of theClip\n' +
                    'on error\n' +
                    '  try\n' +
                    '    set theClips to the clipboard as list of «class furl»\n' +
                    '    repeat with f in theClips\n' +
                    '      set end of theFiles to POSIX path of f\n' +
                    '    end repeat\n' +
                    '  end try\n' +
                    'end try\n' +
                    'set AppleScript\'s text item delimiters to "\\n"\n' +
                    'return theFiles as text',
                ], { encoding: "utf-8", timeout: 3000 });
                const paths = result.trim().split("\n").filter((p) => p.length > 0);
                return paths;
            } catch (e) {
                return [];
            }
        }
        return [];
    });

    electron.ipcMain.handle("read-clipboard-image", () => {
        try {
            const image = electron.clipboard.readImage();
            if (!image || image.isEmpty()) {
                return null;
            }
            return {
                mimeType: "image/png",
                data64: image.toPNG().toString("base64"),
            };
        } catch (e) {
            return null;
        }
    });
}
