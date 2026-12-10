# 透明输出

生图通道原生返回透明 PNG，但部分通道只认提示词里的要求；本机拼表时会检查透明度、裁切和多余物体，不合格的帧直接失败，不做抠图补救。所以透明要求必须写进 `anchorPrompt` 的两种语言里。

## 必写

- 背景完全透明：“背景完全透明（透明 PNG），只有角色本身” / “fully transparent background (transparent PNG), the character only”。
- 无地面与投影：“无地面、无投影、无地台、无场景” / “no ground, no cast shadow, no platform, no scenery”。
- 单个孤立主体：“画面中只有这一个角色，周围留出充足的透明空白” / “a single isolated character with generous empty transparent margins”。
- 全身不裁切：“全身完整入画，头顶、脚底、手和道具都不触及画布边缘” / “full body fully in frame, head, feet, hands and props never touching the canvas edge”。

## 半透明与细碎部件

- 头发、纱、烟、水、玻璃这类半透明或细碎部件：写成角色自身的一部分，边缘清楚，“发丝边缘干净，半透明纱料保持自身颜色，不与背景混色” / “clean hair edges, sheer fabric keeps its own color without blending into a background”。
- 动作带出的水滴、飞沫、尘土：写成少量、靠近角色的小块，不铺满画面，不画成背景特效。
- 发光、描边光晕：只在画风需要时写，且贴着角色轮廓。

## 不要写

- 白底、纯色底、棋盘格、渐变、纸张纹理、暗角或任何背景色；“透明背景”也不写成“白色背景”。
- 环境光遮蔽落在地上的影子、倒影、地面接触阴影、动态模糊、速度线背景。
- `negativePrompt` 写上：地面、投影、倒影、场景背景、纯色背景、棋盘格、多余角色、画面裁切、文字与水印。
