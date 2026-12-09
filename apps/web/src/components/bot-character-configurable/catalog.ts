import { msg } from "gt-react";

/**
 * `centerY` frames small avatars on the body midpoint; `face` sets each shape's
 * eye anchor and playful tilt; `hat` anchors headwear to the head's lean.
 */
export const botShapes = [
  {
    id: "drop",
    centerY: 70,
    label: msg("Drop", { $context: "bot body shape" }),
    face: { x: 67, y: 71, tilt: -7 },
    hat: { x: 60, y: 24, tilt: -8 },
    path: "M55 20C67 16 83 31 96 47C111 66 114 86 102 101C89 116 44 117 28 100C14 84 19 60 32 42C41 30 46 23 55 20Z",
  },
  {
    id: "triangle",
    centerY: 72,
    label: msg("Triangle"),
    face: { x: 64, y: 74, tilt: 4 },
    hat: { x: 65, y: 26, tilt: 4 },
    path: "M51 27C60 15 72 16 80 28L108 77C119 96 108 113 87 113H41C20 113 10 96 21 77Z",
  },
  {
    id: "cloud",
    centerY: 70,
    label: msg("Cloud"),
    face: { x: 66, y: 70, tilt: -6 },
    hat: { x: 58, y: 27, tilt: -10 },
    path: "M35 45C40 21 75 18 89 37C112 37 122 68 107 88C101 97 92 102 82 102C72 115 47 115 39 102C14 104 7 73 21 55C25 50 30 47 35 45Z",
  },
  {
    id: "circle",
    centerY: 68,
    label: msg("Circle"),
    face: { x: 68, y: 66, tilt: 7 },
    hat: { x: 70, y: 22, tilt: 10 },
    path: "M64 20C93 20 113 40 113 68C113 96 92 115 64 115C36 115 15 96 15 68C15 40 35 20 64 20Z",
  },
  {
    id: "capsule",
    centerY: 72,
    label: msg("Capsule"),
    face: { x: 66, y: 71, tilt: -5 },
    hat: { x: 64, y: 36, tilt: -3 },
    path: "M42 35C56 32 72 32 86 35C105 39 116 54 116 72C116 90 105 105 86 109C72 112 56 112 42 109C23 105 12 90 12 72C12 54 23 39 42 35Z",
  },
  {
    id: "peanut",
    centerY: 69,
    label: msg("Peanut"),
    face: { x: 62, y: 67, tilt: -9 },
    hat: { x: 56, y: 22, tilt: -12 },
    path: "M58 21C86 16 110 37 104 61C100 75 89 79 90 91C91 112 62 119 42 111C21 102 18 81 28 67C35 57 31 27 58 21Z",
  },
  {
    id: "diamond",
    centerY: 69,
    label: msg("Diamond"),
    face: { x: 65, y: 68, tilt: 6 },
    hat: { x: 64, y: 22, tilt: 6 },
    path: "M52 24C60 15 69 15 77 24L107 55C117 65 117 75 107 85L77 111C69 118 59 118 51 111L21 85C11 75 11 65 21 55Z",
  },
  {
    id: "bean",
    centerY: 70,
    label: msg("Bean"),
    face: { x: 68, y: 71, tilt: 8 },
    hat: { x: 78, y: 24, tilt: 12 },
    path: "M76 22C104 19 118 47 109 75C101 101 76 116 46 113C19 110 11 86 24 70C34 58 46 61 54 51C62 40 59 24 76 22Z",
  },
  {
    id: "dome",
    centerY: 72,
    label: msg("Dome"),
    face: { x: 65, y: 73, tilt: -4 },
    hat: { x: 64, y: 28, tilt: 0 },
    path: "M15 96C15 53 35 27 64 27C93 27 113 53 113 96C113 107 104 113 93 113H35C24 113 15 107 15 96Z",
  },
  {
    id: "squircle",
    centerY: 69,
    label: msg("Squircle"),
    face: { x: 66, y: 68, tilt: 5 },
    hat: { x: 64, y: 23, tilt: 4 },
    path: "M64 22C101 22 112 33 112 69C112 105 101 115 64 115C27 115 16 105 16 69C16 33 27 22 64 22Z",
  },
  {
    id: "star",
    centerY: 70,
    label: msg("Star"),
    face: { x: 64, y: 72, tilt: -6 },
    hat: { x: 64, y: 22, tilt: -5 },
    path: "M54 25C60 14 68 14 74 25L84 43C87 48 91 49 98 50C118 52 121 67 108 80L98 90C94 94 94 97 96 104C99 117 87 121 75 115L64 110L53 115C41 121 29 117 32 104C34 97 34 94 30 90L20 80C7 67 10 52 30 50C37 49 41 48 44 43Z",
  },
  {
    id: "blob",
    centerY: 69,
    label: msg("Blob"),
    face: { x: 66, y: 69, tilt: 8 },
    hat: { x: 68, y: 24, tilt: 12 },
    path: "M53 23C73 16 83 32 98 40C119 52 120 79 102 93C89 103 82 117 61 114C46 112 43 103 29 99C10 93 11 69 24 55C34 44 30 31 53 23Z",
  },
] as const;

export const botColors = [
  { id: "gray", label: msg("Gray"), fill: "#A1AAB8", shade: "#7E8898", darkBody: false },
  { id: "blue", label: msg("Blue"), fill: "#389BFF", shade: "#1878F0", darkBody: false },
  { id: "orange", label: msg("Orange"), fill: "#FF8424", shade: "#EB5E00", darkBody: false },
  { id: "black", label: msg("Black"), fill: "#3A3E4A", shade: "#23262F", darkBody: true },
  { id: "green", label: msg("Green"), fill: "#22DC7E", shade: "#0DB863", darkBody: false },
  { id: "brown", label: msg("Brown"), fill: "#C28654", shade: "#9E6536", darkBody: false },
  { id: "purple", label: msg("Purple"), fill: "#A37BF4", shade: "#7F54D9", darkBody: false },
  { id: "red", label: msg("Red"), fill: "#FF526E", shade: "#E32C4E", darkBody: false },
  { id: "teal", label: msg("Teal"), fill: "#20D4C4", shade: "#0AAFA2", darkBody: false },
  { id: "yellow", label: msg("Yellow"), fill: "#FFC226", shade: "#EA9F00", darkBody: false },
  { id: "coral", label: msg("Coral"), fill: "#FF6E9A", shade: "#EC4478", darkBody: false },
  { id: "navy", label: msg("Navy"), fill: "#4667B0", shade: "#2F4A8A", darkBody: true },
] as const;

const botAccessories = [
  { id: "none", label: msg("None", { $context: "no bot accessory" }) },
  { id: "bowtie", label: msg("Bow tie") },
  { id: "gentleman", label: msg("Gentleman") },
  { id: "detective", label: msg("Detective") },
  { id: "chef", label: msg("Chef") },
  { id: "builder", label: msg("Builder") },
  { id: "artist", label: msg("Artist") },
  { id: "graduate", label: msg("Graduate") },
  { id: "cowboy", label: msg("Cowboy") },
  { id: "wizard", label: msg("Wizard") },
  { id: "professor", label: msg("Professor") },
  { id: "headphones", label: msg("Headphones") },
  { id: "crown", label: msg("Crown") },
  { id: "pirate", label: msg("Pirate") },
  { id: "firefighter", label: msg("Firefighter") },
  { id: "police", label: msg("Police") },
  { id: "nurse", label: msg("Nurse") },
  { id: "scientist", label: msg("Scientist") },
  { id: "pilot", label: msg("Pilot") },
  { id: "santa", label: msg("Santa") },
  { id: "winter", label: msg("Winter") },
  { id: "summer", label: msg("Summer") },
  { id: "photographer", label: msg("Photographer") },
  { id: "bunny", label: msg("Bunny") },
] as const;

export const botStates = [
  { id: "idle", label: msg("Idle") },
  { id: "working", label: msg("Working") },
  { id: "waiting", label: msg("Waiting") },
  { id: "attention", label: msg("Needs your attention") },
  { id: "done", label: msg("Done", { $context: "bot status" }) },
  { id: "failed", label: msg("Failed") },
  { id: "limited", label: msg("Provider limit") },
] as const;

export type BotShape = (typeof botShapes)[number]["id"];
export type BotColor = (typeof botColors)[number]["id"];
export type BotAccessory = (typeof botAccessories)[number]["id"];
export type BotCharacterState = (typeof botStates)[number]["id"];
export type BotAppearance = { shape: BotShape; color: BotColor; accessory: BotAccessory };

/** Labels are `msg()` text; whatever shows them translates them with `useMessages()`. */
export const botAppearanceCatalog = {
  shapes: botShapes,
  colors: botColors,
  accessories: botAccessories,
};
