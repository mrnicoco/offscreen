const paths = {
  start: ['M2 2h2v10H2zM13 2v10L5 7z'],
  play: ['M3 1.5v11l9.5-5.5z'],
  pause: ['M3 2h3v10H3zM8 2h3v10H8z'],
  undo: [, 'M5 1.5L1.5 5L5 8.5M2 5h7a3.5 3.5 0 010 7H5'],
  redo: [, 'M9 1.5L12.5 5L9 8.5M12 5H5a3.5 3.5 0 000 7h4'],
  search: [, 'M6 1.8a4.2 4.2 0 100 8.4a4.2 4.2 0 000-8.4M9.2 9.2L12.5 12.5'],
  close: [, 'M3 3l8 8M11 3l-8 8'],
  plus: [, 'M7 2v10M2 7h10'],
  open: ['M4 2.5l6 4.5l-6 4.5z'],
  theme: ['M7 1.5a5.5 5.5 0 000 11z', 'M7 1.5a5.5 5.5 0 100 11a5.5 5.5 0 000-11'],
  headphones: [, 'M2 9V7a5 5 0 0110 0v2M2.6 8.5v3M11.4 8.5v3'],
  loop: [, 'M4 3.5h6a2.5 2.5 0 012.5 2.5v2A2.5 2.5 0 0110 10.5H4A2.5 2.5 0 011.5 8V6A2.5 2.5 0 014 3.5M8 1.5L10 3.5L8 5.5'],
} satisfies Record<string, (string | undefined)[]>

export type IconName = keyof typeof paths

export function Icon({ name, size = 14 }: { name: IconName; size?: number }) {
  const [fill, line] = paths[name] as [string?, string?]
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" style={{ flex: 'none' }}>
      {fill && <path d={fill} fill="currentColor" />}
      {line && <path d={line} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  )
}
