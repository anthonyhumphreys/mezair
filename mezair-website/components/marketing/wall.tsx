import Image from "next/image";
import { screen, type ScreenId } from "@/lib/screens";
import { WallDrift } from "./scroll-scene";

type Card = [label: string, id: ScreenId, only?: "phone" | "desktop"];

/** Columns run top to bottom. Each opens on a whole card, clear of the header, so the headline features come first. */
const columns: Card[][] = [
  [
    ["Software factories", "factories-line-mobile"],
    ["Security audit", "surface-findings-mobile", "phone"]
  ],
  [
    ["Sync & Mesh", "mesh-jobs-stream"],
    ["iPhone companion", "companion-home"],
    ["Code review", "surface-review-mobile", "desktop"]
  ],
  [
    ["Every thread", "agents-at-work-rail"],
    ["Security audit", "surface-findings-mobile"],
    ["Move a session", "mesh-session-move"]
  ]
];

/** The slanted wall of captures behind the homepage headline. The ride below describes the main ones in full. */
export function Wall() {
  return (
    <WallDrift>
      <div className="tilt">
        {columns.map((cards, column) => (
          <ul key={column}>
            {cards.map(([label, id, only]) => {
              const shot = screen(id);
              return (
                <li key={id} className={only && `${only}-only`}>
                  <span>{label}</span>
                  <Image
                    src={shot.file}
                    alt=""
                    width={shot.width}
                    height={shot.height}
                    sizes="(max-width: 800px) 58vw, 324px"
                    loading={only ? "lazy" : "eager"}
                  />
                </li>
              );
            })}
          </ul>
        ))}
      </div>
    </WallDrift>
  );
}
