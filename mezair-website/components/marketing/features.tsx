"use client";

import Image from "next/image";
import { useState } from "react";
import { screen } from "@/lib/screens";

const features = [
  [
    "Software factories",
    "Label a GitHub issue and get a pull request back for review. In beta.",
    "factories-line"
  ],
  ["Code review", "See the verdict first, then jump to the file and line behind each finding.", "surface-review"],
  [
    "Security audit",
    "Spot a token in a log statement and ask your agent to fix it right there.",
    "surface-findings"
  ],
  ["CI pipelines", "Trace a failed build to the job that broke it.", "surface-pipeline"],
  [
    "Dependencies",
    "See which packages have advisories, restricted licences or deprecation notices.",
    "surface-dependencies"
  ],
  ["Team workflows", "Give each step to a different agent, then reuse the whole workflow.", "factories-workflows"]
] as const;

export function Features() {
  const [active, setActive] = useState(0);
  return (
    <div className="showcase">
      <ul>
        {features.map(([name, detail, id], index) => (
          <li key={id}>
            <button
              type="button"
              aria-pressed={active === index}
              aria-controls="feature-preview"
              onMouseEnter={() => setActive(index)}
              onFocus={() => setActive(index)}
              onClick={() => setActive(index)}
            >
              <strong>{name}</strong>
              <span>{detail}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="preview" id="feature-preview">
        {features.map(([, , id], index) => {
          const shot = screen(id);
          return (
            <Image
              key={id}
              src={shot.file}
              alt={shot.alt}
              aria-hidden={active !== index}
              width={shot.width}
              height={shot.height}
              sizes="(max-width: 800px) 95vw, (max-width: 1360px) 58vw, 780px"
            />
          );
        })}
      </div>
    </div>
  );
}
