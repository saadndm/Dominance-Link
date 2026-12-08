import { promisify } from "node:util";
import { google } from "googleapis";
import { ProfileNetworthCalculator } from "skyhelper-networth";
import config from "../config.json";
import { fetchGexpForMember } from "../handlers/databaseHandler.ts";
import {
  chat,
  type MessageObject,
  waitForMessage,
} from "../handlers/workerHandler.ts";
import { db, hypixel } from "../index.ts";
import type { NumberObject } from "../types/global";
import type {
  ICommentsAnalyzeRequest,
  ICommentsAnalyzeResponse,
  ICommentsApi,
} from "../types/perspective.ts";
import {
  formatDateForDb,
  getDaysInGuild,
  getESTDate,
  sleep,
  uuidToName,
} from "./clientUtils.js";
import messageToImage from "./messageToImage.ts";

export function formatDate(dateObj: Date) {
  let suffix: string;
  const date = dateObj.getDate();
  switch (date % 10) {
    case 1:
      suffix = "st";
      break;
    case 2:
      suffix = "nd";
      break;
    case 3:
      suffix = "rd";
      break;
    default:
      suffix = "th";
  }
  const month = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ][dateObj.getMonth()];
  return `${date + suffix} ${month} ${dateObj.getFullYear()}`;
}

export function ensureDayExists() {
  const start = new Date(
    new Date("2022-10-17").toLocaleString("en-US", {
      timeZone: "America/New_York",
    }),
  );
  start.setHours(start.getHours() + 4);

  const end = new Date(getESTDate());
  end.setHours(end.getHours() + 4);

  const gexpCols = new Set(
    (
      db.prepare("PRAGMA table_info(gexpHistory)").all() as { name: string }[]
    ).map((c) => c.name),
  );

  const archiveCols = new Set(
    (
      db.prepare("PRAGMA table_info(gexpHistoryArchives)").all() as {
        name: string;
      }[]
    ).map((c) => c.name),
  );

  const missingDates: string[] = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const colName = formatDateForDb(d); // e.g. 2025-10-31
    if (!gexpCols.has(colName) || !archiveCols.has(colName)) {
      missingDates.push(colName);
    }
  }

  if (missingDates.length > 0) {
    db.transaction(() => {
      for (const date of missingDates) {
        if (!gexpCols.has(date)) {
          db.prepare(
            `ALTER TABLE gexpHistory ADD COLUMN "${date}" INTEGER DEFAULT 0`,
          ).run();
        }
        if (!archiveCols.has(date)) {
          db.prepare(
            `ALTER TABLE gexpHistoryArchives ADD COLUMN "${date}" INTEGER DEFAULT 0`,
          ).run();
        }
      }
    })();
  }
}

export async function getProfanityScores(message: string) {
  let filteredMessage: string = message;

  filteredMessage = filteredMessage.replace(/\*([^*]+)\*/g, "$1");

  const connectClient = async () =>
    (
      await google.discoverAPI(
        "https://commentanalyzer.googleapis.com/$discovery/rest?version=v1alpha1",
      )
    )["comments"] as ICommentsApi;

  const analyzeRequest: ICommentsAnalyzeRequest = {
    comment: {
      text: filteredMessage,
    },
    requestedAttributes: {
      TOXICITY: {},
      SEVERE_TOXICITY: {},
      IDENTITY_ATTACK: {},
      INSULT: {},
      PROFANITY: {},
      THREAT: {},
      SEXUALLY_EXPLICIT: {},
    },
  };

  const client = await connectClient();
  const analyze = promisify(client.analyze);

  let response: ICommentsAnalyzeResponse;
  try {
    response = await analyze({
      key: config.keys.googleCloud,
      resource: analyzeRequest,
    });
  } catch (_e) {
    return null;
  }

  const { attributeScores } = response.data;
  return attributeScores;
}

export const limits: NumberObject = {
  TOXICITY: 0.85,
  SEVERE_TOXICITY: 0.5,
  IDENTITY_ATTACK: 0.6,
  INSULT: 0.8,
  PROFANITY: 0.7,
  THREAT: 0.8,
  SEXUALLY_EXPLICIT: 0.8,
  OBSCENE: 0.8,
};

export async function checkProfanity(message: string) {
  const attributeScores = await getProfanityScores(message);
  if (!attributeScores) {
    return false;
  }

  for (const attribute in attributeScores) {
    const attributeScore =
      attributeScores[attribute as keyof typeof attributeScores];
    if (
      attributeScore &&
      "summaryScore" in attributeScore &&
      attributeScore.summaryScore.value >
        limits[attribute as keyof typeof attributeScores]
    ) {
      return true;
    }
  }

  return false;
}

export function generateID(length: number) {
  let result = "";

  const characters = "abcde0123456789";
  const charactersLength = characters.length;

  for (let i = 0; i < length; i++) {
    result += characters.charAt(Math.floor(Math.random() * charactersLength));
  }

  return result;
}

export function timeAgo(input: Date | number) {
  const date = input instanceof Date ? input : new Date(input);

  const ranges: { [key: string]: number } = {
    years: 3600 * 24 * 365,
    months: 3600 * 24 * 30,
    weeks: 3600 * 24 * 7,
    days: 3600 * 24,
    hours: 3600,
    minutes: 60,
    seconds: 1,
  };

  const secondsElapsed = (date.getTime() - Date.now()) / 1000;

  for (const key in ranges) {
    const rangeInSeconds = ranges[key as keyof typeof ranges];

    if (Math.abs(secondsElapsed) >= rangeInSeconds) {
      const delta = secondsElapsed / rangeInSeconds;
      const unitAbbreviation = key.charAt(0);
      return `${Math.round(Math.abs(delta))}${unitAbbreviation} ago`;
    }
  }
}

export function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;

  return `${minutes.toString().padStart(2, "0")}:${remainingSeconds.toString().padStart(2, "0")}`;
}

export async function generateGuildAnnouncement(
  message: string,
  color: string,
) {
  return await messageToImage(
    `§${color}-------------------------------------------------------------§r${message}§${color}-------------------------------------------------------------`,
  );
}

export function camelCaseToWords(s: string) {
  const result = s.replace(/([A-Z])/g, " $1");
  return result.charAt(0).toUpperCase() + result.slice(1);
}

export async function kickPlayer() {
  const guild = await hypixel
    .getGuild("name", "Dominance")
    .then((res) => res.parsed)
    .catch(() => null);

  if (!guild) return;

  const membersSorted = guild.members
    .filter(
      (member) =>
        !["Staff", "Owner", "GUILDMASTER"].includes(member.rank) &&
        getDaysInGuild(member.joinedAt?.toString() ?? "", 0) >= 7,
    )
    .sort((a, b) => a.weeklyExperience - b.weeklyExperience);

  const lowestWeekly = membersSorted.slice(0, 15);
  const lowestMonthly = lowestWeekly
    .sort(
      (a, b) =>
        fetchGexpForMember(a.uuid).monthlyGexp -
        fetchGexpForMember(b.uuid).monthlyGexp,
    )
    .slice(0, 5);

  const toKick = lowestMonthly.sort(
    (a, b) =>
      fetchGexpForMember(a.uuid).lifetimeGexp -
      fetchGexpForMember(b.uuid).lifetimeGexp,
  )[0];

  const breakUuids: string[] = [];
  for (const breakMember of db.prepare("SELECT uuid FROM breaks").all() as [
    { uuid: string },
  ]) {
    breakUuids.push(breakMember.uuid);
  }

  const isOnBreak = breakUuids.includes(toKick.uuid);
  const kickMessage = isOnBreak
    ? `Break. Check the #break channel in discord to rejoin when ready!`
    : `Least active player. You can reapply once active again!`;

  // chat(`/g kick ${await uuidToName(toKick.uuid)} ${kickMessage}`);
  return uuidToName(toKick.uuid);
}

export async function handleGuildInvite(
  name: string,
  retry = false,
): Promise<MessageObject | null> {
  chat(`/g invite ${name}`);

  const receivedMessage = await waitForMessage(
    [
      "to your guild. They have 5 minutes to accept.",
      "You cannot invite this player to your guild!",
      "They will have 5 minutes to accept once they come online!",
      "is already in another guild!",
      "is already in your guild!",
      "to your guild! Wait for them to accept!",
      `Can't find a player by the name of '${name}'`,
      "Your guild is full!",
    ],
    7000,
  );

  if (retry && receivedMessage?.string.includes("Your guild is full!")) {
    await sleep(2000);
    await kickPlayer();
    await sleep(2000);
    return handleGuildInvite(name);
  }

  return receivedMessage;
}

export interface SkyBlockStats {
  level: number;
  skillAverage: number;
  networth: number;
}

export async function fetchSkyBlockStats(
  uuid: string,
): Promise<SkyBlockStats | null> {
  const profiles = await hypixel
    .getSkyBlockProfiles(uuid, { museum: false, garden: false })
    .catch(() => null);
  const profile = profiles?.parsed.selectedProfile;

  if (!profiles || !profile) {
    return null;
  } else {
    const rawProfile = profiles.raw.rawData.profiles?.find(
      (p: { profile_id: string }) => p.profile_id === profile.profileId,
    );
    const memberData = rawProfile?.members?.[profile.me.uuid];
    if (!memberData) return null;

    const museum = await hypixel
      .getSkyBlockMuseum(profile.profileId)
      .catch(() => null);
    const museumProfile = museum?.raw.rawData.members?.[profile.me.uuid];

    const networthCalculator = new ProfileNetworthCalculator(
      memberData,
      museumProfile,
      profile.banking.balance,
    );
    const networthData = await networthCalculator.getNetworth({
      onlyNetworth: true,
    });

    return {
      level: profile.me.leveling.level,
      skillAverage: profile.me.playerData.skills.nonCosmeticAverage,
      networth: networthData.networth,
    };
  }
}
