import base from '../models.json' with { type: 'json' }

// Weights only, no vision projector. The RPC count is local to one Chromium tab.
export const models = {
  q4: { ...base.q4, workers: 0 },
  '4b': { ...base['4b'], workers: 0 },
  '9b': {
    source:
      'https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/3885219b6810b007914f3a7950a8d1b469d598a5/Qwen3.5-9B-Q4_K_M.gguf',
    bytes: 5680522464,
    sha256: '03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8',
    workers: 2,
  },
  m3: {
    source:
      'https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512-GGUF/resolve/eb599d408350ea2bb60452cb86be7c7b2fc28227/Ministral-3-3B-Instruct-2512-Q4_K_M.gguf',
    bytes: 2147023008,
    sha256: '9ed150d4367e68df0ac8e1540f6ddc65b42d0ee26378329d1ecbca60f93fc5f8',
    workers: 0,
  },
  m8: {
    source:
      'https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512-GGUF/resolve/0102285ad796bd99af90f58de616092e5630e970/Ministral-3-8B-Instruct-2512-Q4_K_M.gguf',
    bytes: 5198911904,
    sha256: '33e7a72cf5e6e2cfc2f2847075acc013d68bba023e35310cef86b5cf8fdca761',
    workers: 2,
  },
  g8: {
    source:
      'https://huggingface.co/ibm-granite/granite-4.2-8b-GGUF/resolve/40810e10af3567962da08f06a982d795f4238bd5/granite-4.2-8b-Q4_K_M.gguf',
    bytes: 5347917952,
    sha256: '16a9369d0805f80b7377d25d87f937a90c05dc04ad79173a52001e42c9aab311',
    workers: 2,
  },
}
