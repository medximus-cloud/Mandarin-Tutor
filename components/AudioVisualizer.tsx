import React, { useEffect, useRef } from 'react';

interface AudioVisualizerProps {
  isActive: boolean;
  barColor?: string;
  height?: number;
}

// Simulated visualizer since we don't have direct access to the analyzer node of the internal audio context easily 
// without passing it through prop drilling hell. We will animate based on "isActive" state for a simple effect.
const AudioVisualizer: React.FC<AudioVisualizerProps> = ({ isActive, barColor = "#ef4444", height = 40 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationId: number;
    const barCount = 30;
    const barWidth = canvas.width / barCount;
    
    const animate = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      
      for (let i = 0; i < barCount; i++) {
        // Generate random height if active, else flat line
        let barHeight = isActive ? Math.random() * canvas.height * 0.8 + (canvas.height * 0.2) : 2;
        
        // Make it look a bit more like a wave
        if (isActive) {
           const time = Date.now() / 200;
           const wave = Math.sin(i * 0.5 + time) * 10;
           barHeight = Math.abs(barHeight + wave);
           barHeight = Math.min(barHeight, canvas.height);
        }

        const x = i * barWidth;
        const y = (canvas.height - barHeight) / 2;
        
        ctx.fillStyle = barColor;
        // Rounded bars
        ctx.beginPath();
        ctx.roundRect(x + 1, y, barWidth - 2, barHeight, 2);
        ctx.fill();
      }
      
      animationId = requestAnimationFrame(animate);
    };

    animate();

    return () => cancelAnimationFrame(animationId);
  }, [isActive, barColor]);

  return (
    <canvas 
      ref={canvasRef} 
      width={300} 
      height={height} 
      className="w-full h-full max-w-[300px]"
    />
  );
};

export default AudioVisualizer;