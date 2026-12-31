import { FACEBOOK } from "../facebook/channel";
import { LINKEDIN } from "../linkedin/channel";
import { X } from "../x/channel";
import type { Channel, ChannelId } from "./channel";

export const CHANNELS: Record<ChannelId, Channel> = { linkedin: LINKEDIN, facebook: FACEBOOK, x: X };
export const isChannelId = (v: unknown): v is ChannelId => typeof v === "string" && Object.hasOwn(CHANNELS, v);
export function channelOf(id: string): Channel {
  if (!isChannelId(id)) throw new Error(`unknown channel: ${id}`);
  return CHANNELS[id];
}
