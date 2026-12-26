# In-sample prompt revision

[Original cases](cases.mjs) and [revised prompts](revised.mjs) use the same material. Use the same Qwen3.5 4B file for both. The baseline wording elicited a false gate-opening claim, missed a combat scene and treated a recap as new. The second version names concrete classes of event, asks for a binding of agent and recipient and explicitly suppresses superseded plans. This is post-hoc error analysis.

Run `node lab/run.mjs large`, `node lab/run.mjs revised`, then `node lab/score.mjs lab/large.json lab/revised.json` in a disposable checkout, or trigger [the dedicated Actions workflow](../.github/workflows/quality.yml). The [score file](paired-scores.json) preserves both printed JSON objects from the [paired run](https://github.com/hydra-mesh/distributed-llm/actions/runs/51871183978). The runner used Ubuntu 24.04, Playwright Chromium and two fresh wllama sessions. The artifact host returned 403 when retrieving raw reports here. The successful workflow's log contained the full scorer output. Do not mix those latencies with the separate Linux Cloud results.

| Check | Original | Revised |
|---|---:|---:|
| Positive decisions correct |1/3|3/3|
| Negative decisions correct |2/3|3/3|
| Median decision time |14.82 s|22.94 s|
| Median forced-note time |25.02 s|32.53 s|
| Reference facts |3/7|4/7|
| Omissions |4|3|
| Unsupported assertions under strict role and tense matching |5|4|
| Entity binding / readable Dutch / format out of 3 |1 / 3 / 3|2 / 3 / 1|

**Manual revised-note review.** Key scene earns no facts. The model names Noor as giver and Thoor as recipient, two unsupported bindings. The combat sentence pair earns knockout and survival. Describing Orm as already guarding the bridge adds one unsupported outcome. Payment and passage are both present in the last note. The model retains the obsolete attack as a current plan. This counts as one unsupported claim. Only the key note was one short sentence. No scene tests generalization to real players. The next evaluation should hide the reference labels, recruit independent Dutch raters and include subtle denials, old plans and speaker attribution errors.
