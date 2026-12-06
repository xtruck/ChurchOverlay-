import test from "node:test"
import assert from "node:assert/strict"
import { BibleSearchIndex } from "./bible-search-index"
import type { OfflineBibleData } from "./offline-verse-source"

const FIXTURE: OfflineBibleData = {
  jean: {
    "3": {
      "16": "Car Dieu a tant aimé le monde qu'il a donné son Fils unique, afin que quiconque croit en lui ne périsse point, mais qu'il ait la vie éternelle.",
      "17": "Dieu, en effet, n'a pas envoyé son Fils dans le monde pour qu'il juge le monde, mais pour que le monde soit sauvé par lui.",
    },
  },
  psaumes: {
    "23": {
      "1": "L'Éternel est mon berger: je ne manquerai de rien.",
      "4": "Quand je marche dans la vallée de l'ombre de la mort, je ne crains aucun mal, car tu es avec moi.",
    },
  },
  romains: {
    "8": {
      "28": "Nous savons, du reste, que toutes choses concourent au bien de ceux qui aiment Dieu.",
    },
  },
}

test("BibleSearchIndex: ranks exact phrase and BM25 keyword queries offline", () => {
  const index = new BibleSearchIndex(FIXTURE, "ls1910")
  assert.equal(index.size, 5)

  const love = index.search("Dieu a tant aimé le monde")
  assert.ok(love.length > 0)
  assert.deepEqual(love[0]?.reference, { book: "john", chapter: 3, verse: 16 })

  const shepherd = index.search("éternel berger manquerai")
  assert.deepEqual(shepherd[0]?.reference, { book: "psalm", chapter: 23, verse: 1 })

  const empty = index.search("   ")
  assert.deepEqual(empty, [])
})

test("BibleSearchIndex.buildAsync: matches synchronous index results", async () => {
  const syncIdx = new BibleSearchIndex(FIXTURE)
  const asyncIdx = await BibleSearchIndex.buildAsync(FIXTURE, "ls1910", undefined, 1)
  assert.deepEqual(asyncIdx.search("vallée ombre mort"), syncIdx.search("vallée ombre mort"))
})
