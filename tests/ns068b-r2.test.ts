import test from "node:test";
import assert from "node:assert/strict";
import { sceneryErrors } from "../src/scenery.ts";
import { ArtworkError, validatePlan } from "../src/promptPlan.ts";

const cases: [allowed: boolean, positive: string][] = [
  [false, "A busy street with people crossing the road."],
  [false, "A lone figure on the snowy ridge."],
  [false, "A group of tourists near the castle."],
  [false, "Two people watching the sunset."],
  [false, "A distant human silhouette on the horizon."],
  [false, "Pedestrians crossing a neon-lit street."],
  [true, "An empty plaza without a single person."],
  [true, "No people or human silhouettes."],
  [true, "A secluded lake, no crowd of people."],
  [true, "No people, no faces, no human figures."],
  [true, "A deserted street without pedestrians."],
  [true, "An empty landscape free of human presence."],
  [true, "A mountain silhouette against the sunset."],
  [true, "A dramatic cliff face above the ocean."],
  [true, "An empty pedestrian bridge."],
  [true, "A distant castle with no people nearby."],
  [false, "No people in the foreground, but a woman stands near the castle."],
  [false, "No human silhouettes. A lone traveler walks across the snow."],
  [true, "No people or human figures. A distant mountain silhouette rises above the clouds."],
  [true, "No people, faces, or human silhouettes."],
  [true, "A valley without any tourists or pedestrians."],
  [true, "A pedestrian crossing beside a cliff face."],
  [true, "A geometric figure on a rock face."],
  [false, "No people; tourists gather at the gate."],
  [false, "No people, a lone figure on the horizon."],
  [false, "No people and a woman stands at the gate."],
  [false, "No crowd of people or human figures, but pedestrians cross the bridge."],
  [false, "No people, tourists are walking along the shore."],
  [false, "No people and no text, desktop icons."],
  [true, "No people, no human silhouettes, no logo or watermark."],
  [true, "Empty pedestrian zone with a distant mountain silhouette."],
  [false, "Two figures walking by the lake."],
  [true, "An empty pier without a single human figure."],
  [false, "A lone pedestrian crossing the road."],
  [false, "No people, but a crowd of tourists."],
  [true, "No people or human figures. A cliff face rises above the lake."],
  [false, "No people and tourists stand on the bridge."],
  [true, "A single silhouette of a castle on a hill."],
  [true, "An isolated man-made island, people-free streets."],
  [false, "A human presence in the valley."],
  [false, "A pedestrian stands beside a quiet road."],
  [true, "No human figures or faces, a pedestrian path along the lake."],
  [true, "No people or tourists, only a man-made lake."],
  [false, "No people nearby. A traveler at the gate."],
  [true, "A winter valley without a crowd of tourists."],
  [true, "An empty road with no people, cars or trucks."],
  [false, "No people, but a group of tourists on the pier."],
];

for (const [allowed, positive] of cases) {
  test(`NS-068B R2 ${allowed ? "accept" : "reject"} | ${positive}`, () => {
    const plan = {
      concept: { title: "Lake", titleRu: "Озеро", description: "Lake", descriptionRu: "Озеро", shared: "Lake" },
      frames: [{ frame: 1, model: "duskrose", summary: "Lake", summaryRu: "Озеро", positive }],
    };
    const check = () => validatePlan(plan, { contentMode: "scenery", models: ["duskrose"] });
    assert.equal(sceneryErrors(positive).length === 0, allowed);
    if (allowed) assert.equal(check().frames[0].positive, positive);
    else assert.throws(check, ArtworkError);
  });
}
