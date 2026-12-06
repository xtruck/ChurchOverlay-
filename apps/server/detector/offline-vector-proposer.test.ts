import test from "node:test"
import assert from "node:assert/strict"
import { OfflineVectorProposer } from "./offline-vector-proposer"
import type { OfflineBibleData } from "../verse/offline-verse-source"

const CORPUS: OfflineBibleData = {
  jean: {
    "3": {
      "16": "Car Dieu a tant aimé le monde qu'il a donné son Fils unique, afin que quiconque croit en lui ne périsse point, mais qu'il ait la vie éternelle.",
    },
    "14": {
      "6": "Jésus lui dit: Je suis le chemin, la vérité, et la vie. Nul ne vient au Père que par moi.",
    },
  },
  psaumes: {
    "23": {
      "1": "L'Éternel est mon berger: je ne manquerai de rien.",
      "4": "Quand je marche dans la vallée de l'ombre de la mort, je ne crains aucun mal, car tu es avec moi.",
    },
    "119": {
      "105": "Ta parole est une lampe à mes pieds, et une lumière sur mon sentier.",
    },
  },
  philippiens: {
    "4": {
      "13": "Je puis tout par celui qui me fortifie.",
    },
  },
}

test("OfflineVectorProposer: proposes paraphrased verse offline and enforces cooldown", () => {
  let now = 100_000
  const proposer = new OfflineVectorProposer(CORPUS, { now: () => now })

  // Paraphrase of John 3:16 without stating the reference
  const hit = proposer.propose("Dieu a tellement aimé l'humanité qu'il a offert son enfant unique pour la vie éternelle")
  assert.ok(hit)
  assert.deepEqual(hit.reference, { book: "john", chapter: 3, verse: 16 })
  assert.ok(hit.score >= 0.34)

  // Immediate repeat is suppressed by cooldown
  now += 10_000
  assert.equal(
    proposer.propose("Dieu a tellement aimé l'humanité qu'il a offert son enfant unique pour la vie éternelle"),
    null
  )

  // After cooldown elapses it may propose again
  now += 60_000
  const hit2 = proposer.propose("Dieu a tellement aimé l'humanité qu'il a offert son enfant unique pour la vie éternelle")
  assert.deepEqual(hit2?.reference, { book: "john", chapter: 3, verse: 16 })
})

test("OfflineVectorProposer: ignores short utterances and unrelated sermon speech", async () => {
  const proposer = await OfflineVectorProposer.buildAsync(CORPUS, {}, 1)
  assert.equal(proposer.propose("Bonjour amen"), null)
  assert.equal(proposer.propose("N'oubliez pas le pique-nique samedi midi dans le jardin de la mairie"), null)
})
