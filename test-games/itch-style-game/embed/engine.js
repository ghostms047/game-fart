const nebula = new Image();
nebula.src = 'assets/nebula.png';

export function start(canvas, state) {
  const context = canvas.getContext('2d');
  context.fillStyle = '#101820';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(nebula, 0, 0);
  return state;
}
