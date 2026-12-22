import { split } from '../src/catalogue.ts'
import { svg } from './dom.ts'

const [cream, red, blue, gold, mint] = ['#fff0c4', '#ff6646', '#6a55da', '#ffd45c', '#78debf']
// The dark shapes follow the palette. Each other colour is the same in both.
const ink = 'var(--desk)'

const rect = (x: number, y: number, width: number, height: number, fill: string, rx = 0) =>
  svg('rect', { x, y, width, height, fill, rx })
const dot = (cx: number, cy: number, r: number, fill: string) => svg('circle', { cx, cy, r, fill })
const path = (d: string, fill: string, stroke = 'none', width = 0) =>
  svg('path', {
    d,
    fill,
    stroke,
    'stroke-width': width,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  })
const line = (d: string, color: string, width: number) => path(d, 'none', color, width)
const at = (x: number, y: number, ...parts: SVGElement[]) =>
  svg('g', { transform: `translate(${x} ${y})` }, ...parts)
const star = (x: number, y: number) =>
  at(x, y, path('M0 -15Q1 -1 12 0Q1 1 0 15Q-1 1 -12 0Q-1 -1 0 -15', cream))
const floor = () => rect(20, 178, 500, 6, ink, 3)

const cat = (x: number, y: number) =>
  at(
    x,
    y,
    line('M-16 -9C-64 4 -78 -18 -68 -31', ink, 10),
    path('M-32 0Q-46 -41 -23 -59L-26 -97L-8 -82H12L30 -97L26 -60Q43 -41 34 0Z', ink),
    dot(-11, -65, 5, gold),
    dot(13, -65, 5, gold),
    line('M-11 -67v4M13 -67v4', ink, 2),
    path('M-3 -57h8l-4 4Z', red),
  )

/** A cat at a desk. The screen shows text and no bars, because a drawn bar could pass for data. */
const room = () => [
  path('M75 177V86a80 80 0 0 1 160 0v91Z', '#7053dc'),
  dot(180, 72, 37, '#fff1a7'),
  path('M75 131Q142 61 235 126V177H75Z', '#f76648'),
  path('M75 122Q149 162 235 98V177H75Z', '#362253'),
  line('M155 10V177M76 92H234', ink, 6),
  path('M17 173h507v8H17zM46 181h12v17H46zM481 181h12v17h-12z', ink),
  rect(266, 46, 157, 99, ink, 9),
  path('M332 142h24v23h24v8h-72v-8h24z', ink),
  rect(274, 54, 141, 77, '#fff6de', 4),
  line('M288 70h58M288 86h92M320 102h74M330 118h52', '#6d52ce', 6),
  line('M277 173c-25-5-42-34-72-19-20 11-27-4-22-12', ink, 10),
  svg('ellipse', { cx: 272, cy: 146, rx: 37, ry: 30, fill: ink }),
  path('M249 117l2-39 18 17 20-1 18-17 1 40q-4 23-30 23t-29-23', ink),
  line('M261 112q5 7 10 0m14 0q5 7 10 0', '#fff4b7', 3),
  path(
    'M446 143h44l-5 30h-34zM467 145q-47-10-37-53 34 8 37 53M468 142q-13-61 25-74 7 39-25 74M469 144q20-37 47-31-7 26-47 31',
    ink,
  ),
  path('M68 174q-2-29-22-41h44q-16 17-11 41', '#f76543'),
  path('M65 136Q13 129 28 92q33 5 37 44M65 135Q45 76 85 61q8 41-20 74', ink),
]

const electricity = () => [
  floor(),
  dot(280, 95, 84, red),
  path('M58 178Q174 73 284 178Q390 69 496 178', blue),
  rect(198, 95, 155, 83, ink),
  path('M170 100L276 21L380 100Z', ink),
  rect(311, 40, 22, 44, ink),
  rect(218, 116, 32, 34, gold),
  rect(299, 116, 32, 34, gold),
  rect(261, 125, 28, 53, blue),
  line('M234 116v34m81 0v-34M218 133h32m49 0h32', ink, 4),
  path('M278 40l-27 44h20l-5 28 31-47h-21l14-25Z', cream),
  line(
    'M80 178V48M51 62h58M462 178V48m-29 14h58M80 60Q140 131 212 66M462 60Q395 125 348 71',
    ink,
    5,
  ),
  star(147, 42),
  star(408, 91),
]

const air = () => [
  floor(),
  rect(140, 12, 240, 166, ink, 8),
  rect(148, 20, 224, 151, '#4286cc'),
  dot(311, 65, 33, gold),
  path('M148 126Q190 61 276 135Q331 85 372 112V171H148Z', mint),
  path('M148 137Q252 178 372 110V171H148Z', blue),
  rect(256, 17, 8, 157, ink),
  path('M140 15L86 42V176L140 170ZM380 15L434 42V176L380 170Z', cream, ink, 6),
  line(
    'M24 105C87 65 171 144 223 97C246 74 203 57 202 84M51 129Q116 117 169 145M313 127C285 124 302 92 324 110S397 145 503 86',
    '#fffdf0',
    6,
  ),
  rect(400, 135, 49, 43, red, 8),
  path(
    'M424 137Q367 121 388 79Q418 93 424 137Q422 58 469 51Q475 92 424 137Q485 81 501 114Q490 137 424 137',
    ink,
  ),
]

const appliance = () => [
  floor(),
  dot(235, 99, 89, red),
  rect(167, 20, 160, 158, ink, 10),
  rect(174, 27, 146, 144, cream, 6),
  rect(183, 37, 44, 12, ink, 3),
  dot(290, 43, 9, blue),
  dot(309, 43, 4, red),
  dot(247, 112, 54, ink),
  dot(247, 112, 43, blue),
  path('M206 105Q230 133 278 89Q248 134 286 123Q239 188 206 105', mint),
  line('M223 92q13-19 35-11', cream, 6),
  path('M339 135h124l-13 43h-98Z', ink),
  path('M349 135q5-43 50-25q53-27 59 25Z', blue),
  path('M381 110h26v42q-32 24-37 0l11-12Z', red),
  line('M35 72Q92 107 166 62', ink, 4),
  path('M69 86l28 1v39l-25 16q-25-10-2-26Z', gold),
  star(129, 126),
  star(392, 62),
  star(435, 81),
]

const doorbell = () => [
  floor(),
  rect(158, 10, 174, 168, ink, 5),
  rect(167, 18, 156, 160, blue),
  path('M192 93V75a53 43 0 0 1 106 0V93Z', gold),
  line('M245 28v65M191 68h105', ink, 6),
  rect(211, 113, 68, 12, ink, 5),
  dot(306, 119, 8, cream),
  rect(350, 58, 32, 52, ink, 10),
  dot(366, 72, 6, blue),
  dot(366, 94, 8, cream),
  line('M395 70q12 11 0 22M408 58q24 23 0 45M422 46q35 34 0 68', red, 6),
  rect(63, 118, 124, 60, red),
  rect(110, 118, 24, 29, cream),
  rect(343, 135, 93, 43, gold),
  rect(378, 135, 20, 22, cream),
  star(80, 63),
]

const paw = (x: number) => [
  dot(x, 158, 10, ink),
  dot(x - 12, 145, 4, ink),
  dot(x, 140, 5, ink),
  dot(x + 12, 145, 4, ink),
]

const flap = () => [
  floor(),
  dot(261, 97, 88, gold),
  path('M182 178V94Q182 36 249 36H288Q355 36 355 94V178Z', ink),
  path('M190 170V96Q190 44 249 44H288Q347 44 347 96V170Z', blue),
  rect(220, 65, 105, 95, cream, 38),
  rect(226, 71, 93, 97, ink, 35),
  rect(168, 147, 202, 31, red, 13),
  cat(133, 178),
  star(390, 64),
  star(426, 105),
  star(88, 40),
  ...paw(393),
  ...paw(452),
]

export const scenes = { room, electricity, air, appliance, doorbell, flap }
export type Scene = keyof typeof scenes

/** Variants of a story share the scene of their family. */
const families: Record<string, Scene> = {
  presence: 'room',
  motionNights: 'room',
  grid: 'electricity',
  gridNight: 'electricity',
  air: 'air',
  airGap: 'air',
  cycles: 'appliance',
  doorbell: 'doorbell',
  quiet: 'doorbell',
  flap: 'flap',
  flapNight: 'flap',
}
export const sceneOf = (id: string): Scene => families[split(id)[0]]!

/** A decoration, so a screen reader skips it. */
export const scene = (name: Scene) =>
  svg('svg', { viewBox: '0 0 540 198', class: 'scene', 'aria-hidden': 'true' }, ...scenes[name]())
