import { parentPort } from "node:worker_threads";
import mineflayer from "mineflayer";
import config from "../config.json";

let bot: mineflayer.Bot | undefined;
let spawned = false;
let reconnectTimeout: Timer | undefined;
let reconnectAttempts = 0;

const RECONNECT_BASE_DELAY = 2500;
const RECONNECT_MAX_DELAY = 5 * 60 * 1000;

function clearReconnect() {
  if (!reconnectTimeout) return;

  clearTimeout(reconnectTimeout);
  reconnectTimeout = undefined;
}

// Keep listeners so mineflayer can clean up stuff like its physics timer
function cleanupBot() {
  spawned = false;
  if (!bot) return;

  const oldBot = bot;
  bot = undefined;
  oldBot.quit();
}

function scheduleReconnect() {
  if (reconnectTimeout) return;

  const delay = Math.min(
    RECONNECT_BASE_DELAY * 2 ** reconnectAttempts,
    RECONNECT_MAX_DELAY,
  );
  reconnectAttempts++;
  if (reconnectAttempts > 1) {
    console.warn(
      `[RELOG] reconnect attempt ${reconnectAttempts} in ${Math.round(delay / 1000)}s`,
    );
  }

  reconnectTimeout = setTimeout(() => {
    reconnectTimeout = undefined;
    createBot();
  }, delay);
}

function createBot() {
  clearReconnect();
  cleanupBot();

  const current = mineflayer.createBot({
    host: "mc.hypixel.net",
    auth: "microsoft",
    username: config.minecraft.ign,
    version: "1.8.9",
    viewDistance: "tiny",
    chatLengthLimit: 256,
    defaultChatPatterns: false,
  });
  bot = current;

  current.on("error", (error) => {
    if (bot !== current) return;
    if (error.message.includes("ETIMEDOUT")) {
      console.warn("[RELOG] worker mineflayer connection timed out");
    } else {
      console.error("[RELOG] worker mineflayer error", error);
    }
  });

  current.on("message", (message, messagePosition) => {
    if (bot !== current) return;
    parentPort?.postMessage({
      type: "message",
      string: message.toString(),
      motd: message.toMotd(),
      messagePosition,
    });
  });

  current.on("login", () => {
    if (bot !== current) return;
    parentPort?.postMessage({ type: "login" });
  });

  current.on("spawn", () => {
    if (bot !== current) return;
    reconnectAttempts = 0;
    spawned = true;
    parentPort?.postMessage({ type: "spawn" });
  });

  current.on("kicked", (reason, loggedIn) => {
    if (bot !== current) return;
    console.warn(
      `[RELOG] worker kicked ${loggedIn ? "while playing" : "during login"}: ${reason}`,
    );
  });

  current.on("end", () => {
    if (bot !== current) return;
    spawned = false;
    parentPort?.postMessage({ type: "end" });
    scheduleReconnect();
  });
}

parentPort?.on("message", (msg) => {
  if (msg.type === "startBot") {
    if (bot) return;
    createBot();
  } else if (msg.type === "restartBot") {
    createBot();
  } else if (msg.type === "send") {
    if (spawned) {
      bot?.chat(msg.content);
    } else {
      console.error("Bot has not spawned yet. Cannot send message.");
    }
  }
});
