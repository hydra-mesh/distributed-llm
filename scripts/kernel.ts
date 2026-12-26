// Fixed GGML block layouts. All addresses and loop bounds come from the pinned manifest.
// Convert finite IEEE binary16 scales including subnormals.
@inline
function half(p: i32): f32 {
  const b = load<u16>(p) as i32
  const m = b & 32767
  const value = m < 1024 ? f32(m) * f32(5.960464477539063e-8) : reinterpret<f32>((m + 114688) << 13)
  return b >= 32768 ? -value : value
}

// Q5_0 has 16 packed bytes and a 32-bit bitplane.
export function embedding(w:i32, y:i32):void {
  for(let i=0;i<896;i+=32,w+=22){
    const d=half(w), bits=load<u32>(w+2)
    for(let j=0;j<32;j++){
      const n=(i32(load<u8>(w+6+(j&15))) >> ((j>>4)*4)) & 15
      store<f32>(y+4*(i+j),d*f32(i32(n)+i32((bits>>j)&1)*16-16))
    }
  }
}

function q5(w:i32,x:i32,cols:i32):f32 {
  let total:f32=0
  for(let i=0;i<cols;i+=32,w+=22,x+=128){
    let sum:f32=0
    const bits=load<u32>(w+2)
    for(let j=0;j<16;j++){
      const v=i32(load<u8>(w+6+j))
      sum+=load<f32>(x+4*j)*f32((v&15)+i32((bits>>j)&1)*16-16)
      sum+=load<f32>(x+64+4*j)*f32((v>>4)+i32((bits>>(16+j))&1)*16-16)
    }
    total+=half(w)*sum
  }
  return total
}

function q8(w:i32,x:i32,cols:i32):f32 {
  let total=f32x4.splat(0)
  for(let i=0;i<cols;i+=32,w+=34,x+=128){
    let sum=f32x4.splat(0)
    for(let j=0;j<32;j+=8){
      const v=v128.load8x8_s(w+2+j)
      sum=f32x4.add(sum,f32x4.mul(v128.load(x+4*j),f32x4.convert_i32x4_s(i32x4.extend_low_i16x8_s(v))))
      sum=f32x4.add(sum,f32x4.mul(v128.load(x+4*j+16),f32x4.convert_i32x4_s(i32x4.extend_high_i16x8_s(v))))
    }
    total=f32x4.add(total,f32x4.mul(f32x4.splat(half(w)),sum))
  }
  return f32x4.extract_lane(total,0)+f32x4.extract_lane(total,1)+f32x4.extract_lane(total,2)+f32x4.extract_lane(total,3)
}

// Q6_K stores four 32-element groups per half superblock.
function q6(w:i32,x:i32,cols:i32):f32 {
  let total:f32=0
  for(let i=0;i<cols;i+=256,w+=210){
    for(let g=0;g<16;g++){
      const scale=half(w+208)*f32(load<i8>(w+192+g))
      const q=w+(g>>3)*64+(g&2)*16+(g&1)*16
      const h=w+128+(g>>3)*32+(g&1)*16
      let sum:f32=0
      for(let j=0;j<16;j++,x+=4){
        const low=(i32(load<u8>(q+j))>>(g&4))&15
        const high=(i32(load<u8>(h+j))>>(g&6))&3
        sum+=load<f32>(x)*f32(low+high*16-32)
      }
      total+=scale*sum
    }
  }
  return total
}

function q4(w:i32,x:i32,cols:i32):f32 {
  let total:f32=0
  for(let i=0;i<cols;i+=256,w+=144){
    for(let g=0;g<8;g++){
      const s=w+4+g
      const a=i32(load<u8>(s)), b=i32(load<u8>(s+4))
      const scale=half(w)*f32(g<4?a&63:(b&15)|((i32(load<u8>(s-4))>>6)<<4))
      const min=half(w+2)*f32(g<4?b&63:(b>>4)|((a>>6)<<4))
      for(let j=0;j<32;j++,x+=4){
        const n=(i32(load<u8>(w+16+32*(g>>1)+j))>>((g&1)*4))&15
        total+=load<f32>(x)*(scale*f32(n)-min)
      }
    }
  }
  return total
}

export function project(kind:i32,w:i32,x:i32,y:i32,cols:i32,rows:i32,stride:i32):void {
  for(let r=0;r<rows;r++,w+=stride){
    const v=kind==8?q8(w,x,cols):kind==6?q5(w,x,cols):kind==14?q6(w,x,cols):q4(w,x,cols)
    store<f32>(y+4*r,v)
  }
}
