import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import vm from 'node:vm'
import {
  AutoTokenizer, EosTokenCriteria, MaxLengthCriteria, InterruptableStoppingCriteria, env,
} from '@huggingface/transformers'

const root = resolve(process.argv[2])
const read = name => readFileSync(join(root, name), 'utf8')
const optional = name => existsSync(join(root, name)) ? read(name) : null
env.allowRemoteModels = false
const tokenizer = await AutoTokenizer.from_pretrained(root, { local_files_only: true })
if (!tokenizer.chat_template) tokenizer.chat_template = optional('chat_template.jinja')
assert.ok(tokenizer.chat_template)

const bundle = new vm.Script(readFileSync('native/App/Fixtures/native-tokenizer.js', 'utf8'))
const scope = { TextEncoder, TextDecoder, performance, console }
bundle.runInNewContext(scope)
const candidate = scope.AxForgeTokenizer.create(read('tokenizer.json'), read('tokenizer_config.json'),
  optional('chat_template.jinja'), read('config.json'), optional('generation_config.json'))
const config = JSON.parse(read('config.json'))
const generation = JSON.parse(optional('generation_config.json'))
let eos
for (const value of [config, config.decoder, config.generator, config.text_config, generation]) {
  if (value && typeof value === 'object' && 'eos_token_id' in value) eos = value.eos_token_id
}
const stopIds = Array.isArray(eos) ? eos : [eos]
assert.deepEqual(stopIds, [248046, 248044])
assert.deepEqual(Array.from(candidate.stopIds()), stopIds)
const reference = {
  format: messages => tokenizer.apply_chat_template(messages, {
    tokenize: false, add_generation_prompt: true, enable_thinking: false,
  }),
  encode: (value, special = false) => tokenizer(value, {
    add_special_tokens: special, return_tensor: false,
  }).input_ids,
  decode: (ids, skipSpecial = true) => tokenizer.decode(ids, { skip_special_tokens: skipSpecial }),
  controls: { bos: tokenizer.bos_token_id ?? undefined, eos: tokenizer.eos_token_id ?? undefined,
    special: tokenizer.all_special_ids },
  stops(ids, eos, limit) {
    const interrupt = new InterruptableStoppingCriteria()
    interrupt.interrupt()
    return {
      eos: new EosTokenCriteria(eos)(ids.map(id => [id]), []),
      length: new MaxLengthCriteria(limit)([limit - 1, limit, limit + 1].map(length => Array(length).fill(0)), []),
      interrupted: interrupt([[0]], [])[0],
    }
  },
}
const cases = scope.AxForgeTokenizer.compareCases(reference, stopIds)
  .map(({ encodeMs, decodeMs, ...value }) => value)
const expected = JSON.stringify(cases)
assert.equal(cases.length, 15)
assert.deepEqual(JSON.parse(candidate.cases()), JSON.parse(expected))
writeFileSync(process.argv[3], expected)
console.log('15 tokenizer cases match the independent Transformers.js reference in Node.')
