/** Keep URLs, paths, prompts and native diagnostics out of downloaded metadata. */
export function failureCode(message:string) {
 if (/cancelled/i.test(message)) return 'cancelled'
 if (/SHA-256|Oversized model/.test(message)) return 'integrity'
 if (/QuotaExceeded|disk space/i.test(message)) return 'quota'
 if (/OPFS|getDirectory|createWritable|file handle/i.test(message)) return 'storage'
 if (/bad_alloc|out of memory|allocation failed/i.test(message)) return 'allocation'
 if (/fetch|HTTP|network/i.test(message)) return 'network'
 if (/WebGPU|GPU device/i.test(message)) return 'gpu'
 return 'runtime'
}
